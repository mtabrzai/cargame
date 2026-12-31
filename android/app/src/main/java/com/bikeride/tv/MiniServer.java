package com.bikeride.tv;

import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.EOFException;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.NetworkInterface;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.SocketException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.Enumeration;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;

/**
 * Self-contained game server inside the Fire TV app (port of server.js + lib/wsmini.js).
 *
 * - HTTP: serves the bundled web app (assets/web) so the TV WebView loads http://127.0.0.1:&lt;port&gt;/
 * - WebSocket: same protocol as server.js (phone: hello|i|a|l|p, TV: hello|s|e|newcode,
 *   server: welcome|peers|tv|err|q|replaced), /ws or any path
 * - pairs the TV page with phones by a 4-letter room code and passes messages between them;
 *   the game itself runs in the TV page (public/sim.js), so there is only one copy of the rules
 * - UDP discovery responder (like FireCric): answers BIKERIDE_DISCOVER 1 with BIKERIDE 1 &lt;ip&gt; &lt;port&gt; &lt;name&gt;
 *
 * Pure Java (no android.* imports) so it can be unit-tested on the JVM via main().
 */
public class MiniServer {

    public interface AssetSource {
        /** @param path URL path starting with '/', e.g. "/index.html" */
        byte[] read(String path) throws IOException;
    }

    public static final int DEFAULT_HTTP_PORT = 8080;
    public static final int DISCOVERY_UDP_PORT = 8772;
    public static final String DISCOVER_REQUEST = "BIKERIDE_DISCOVER 1";
    public static final String DISCOVER_REPLY_PREFIX = "BIKERIDE 1 ";

    private static final String WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

    private static final long ROOM_TTL_MS = 5 * 60 * 1000;
    private static final String ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
    private static final int MAX_MSG = 2048;
    private static final int PHONE_QUIET_MS = 6000; // phones say hello twice a second; after this long one is gone
    private static final int REQUEST_MS = 15000;    // a connection that never finishes its request
    private static final byte[] LAST = new byte[0]; // queue marker: close after sending everything before it

    private static final Map<String, String> MIME = new LinkedHashMap<>();
    static {
        MIME.put(".html", "text/html; charset=utf-8");
        MIME.put(".js", "text/javascript; charset=utf-8");
        MIME.put(".css", "text/css; charset=utf-8");
        MIME.put(".json", "application/json; charset=utf-8");
        MIME.put(".webmanifest", "application/manifest+json; charset=utf-8");
        MIME.put(".png", "image/png");
        MIME.put(".svg", "image/svg+xml");
        MIME.put(".ico", "image/x-icon");
        MIME.put(".jpg", "image/jpeg");
    }

    private final AssetSource assets;
    private final String name;
    private final SecureRandom random = new SecureRandom(); // the code is the only thing that keeps strangers out
    private final Map<String, Room> rooms = new ConcurrentHashMap<>();
    private final List<WSConn> conns = new CopyOnWriteArrayList<>();
    private ServerSocket serverSocket;
    private DatagramSocket udpSocket;
    private ScheduledExecutorService ticker;
    private volatile boolean running;
    private int httpPort = -1;

    /** @param name what the phone calls this TV, e.g. "Living room" */
    public MiniServer(AssetSource assets, String name) {
        this.assets = assets;
        String n = name == null ? "" : name.replaceAll("\\p{Cntrl}", " ").trim();
        this.name = n.isEmpty() ? "Bike Ride TV" : n.length() > 40 ? n.substring(0, 40) : n;
    }

    public int getPort() {
        return httpPort;
    }

    public synchronized int start(int preferredPort) throws IOException {
        if (running) {
            return httpPort;
        }
        serverSocket = new ServerSocket(preferredPort);
        httpPort = serverSocket.getLocalPort();
        running = true;
        startDiscovery();
        ticker = Executors.newSingleThreadScheduledExecutor(r -> {
            Thread t = new Thread(r, "br-tick");
            t.setDaemon(true);
            return t;
        });
        ticker.scheduleAtFixedRate(this::dropOldRooms, 30, 30, TimeUnit.SECONDS);
        Thread accept = new Thread(this::acceptLoop, "br-accept");
        accept.setDaemon(true);
        accept.start();
        return httpPort;
    }

    public synchronized void stop() {
        running = false;
        if (ticker != null) {
            ticker.shutdownNow();
        }
        if (serverSocket != null) {
            try { serverSocket.close(); } catch (IOException ignored) { }
        }
        if (udpSocket != null) {
            udpSocket.close();
        }
        for (WSConn c : conns) {
            c.close();
        }
    }

    // ---------------- HTTP + accept loop ----------------

    private void acceptLoop() {
        while (running) {
            try {
                Socket s = serverSocket.accept();
                s.setTcpNoDelay(true);
                s.setSoTimeout(REQUEST_MS);
                Thread t = new Thread(() -> handleConnection(s), "br-conn");
                t.setDaemon(true);
                t.start();
            } catch (IOException e) {
                if (running) {
                    // transient; keep accepting
                }
            }
        }
    }

    private void handleConnection(Socket s) {
        try {
            BufferedInputStream in = new BufferedInputStream(s.getInputStream());
            String header = readHttpHeader(in);
            if (header == null) {
                s.close();
                return;
            }
            String[] lines = header.split("\r\n");
            String requestLine = lines[0];
            Map<String, String> headers = new LinkedHashMap<>();
            for (int i = 1; i < lines.length; i++) {
                int c = lines[i].indexOf(':');
                if (c > 0) {
                    headers.put(lines[i].substring(0, c).trim().toLowerCase(Locale.US),
                            lines[i].substring(c + 1).trim());
                }
            }
            String path = requestLine.split(" ")[1];
            String upgrade = headers.get("upgrade");
            if (upgrade != null && upgrade.equalsIgnoreCase("websocket") && headers.containsKey("sec-websocket-key")) {
                handshake(s, in, headers.get("sec-websocket-key"));
                WSConn conn = new WSConn(s, in);
                conns.add(conn);
                Thread writer = new Thread(conn::writeLoop, "br-send");
                writer.setDaemon(true);
                writer.start();
                conn.readLoop();
                conns.remove(conn);
                writer.interrupt();
            } else {
                serveHttp(s, path);
            }
        } catch (IOException e) {
            try { s.close(); } catch (IOException ignored) { }
        }
    }

    private static String readHttpHeader(InputStream in) throws IOException {
        ByteArrayOutputStream buf = new ByteArrayOutputStream();
        int b;
        int matched = 0;
        byte[] end = {'\r', '\n', '\r', '\n'};
        while ((b = in.read()) != -1) {
            buf.write(b);
            matched = (b == (end[matched] & 0xff)) ? matched + 1 : (b == '\r' ? 1 : 0);
            if (matched == 4) {
                return buf.toString("UTF-8");
            }
            if (buf.size() > 16384) {
                return null;
            }
        }
        return null;
    }

    private void serveHttp(Socket s, String rawPath) throws IOException {
        OutputStream out = s.getOutputStream();
        int query = rawPath.indexOf('?');
        if (query >= 0) rawPath = rawPath.substring(0, query);
        String p;
        try {
            p = java.net.URLDecoder.decode(rawPath, "UTF-8");
        } catch (IllegalArgumentException e) {
            p = rawPath;
        }
        if (p.equals("/healthz") || p.equals("/tv")) { // "/tv": how a phone knows this really is the game
            String ok = p.equals("/tv") ? DISCOVER_REPLY_PREFIX.trim() : "ok";
            writeHttp(out, 200, "text/plain", ok.getBytes(StandardCharsets.UTF_8));
            s.close();
            return;
        }
        if (p.equals("/")) {
            p = "/index.html";
        } else if (!p.contains(".")) {
            p = p + ".html";
        }
        if (p.contains("..")) {
            writeHttp(out, 403, "text/plain", "forbidden".getBytes(StandardCharsets.UTF_8));
            s.close();
            return;
        }
        byte[] data;
        try {
            data = assets.read(p);
        } catch (IOException e) {
            data = null;
        }
        if (data == null) {
            writeHttp(out, 404, "text/plain", "not found".getBytes(StandardCharsets.UTF_8));
        } else {
            String ext = p.substring(p.lastIndexOf('.')).toLowerCase(Locale.US);
            String mime = MIME.getOrDefault(ext, "application/octet-stream");
            writeHttp(out, 200, mime, data);
        }
        s.close();
    }

    private static void writeHttp(OutputStream out, int code, String mime, byte[] data) throws IOException {
        String reason = code == 200 ? "OK" : code == 404 ? "Not Found" : "Forbidden";
        String head = "HTTP/1.1 " + code + " " + reason + "\r\n"
                + "Content-Type: " + mime + "\r\n"
                + "Cache-Control: no-store\r\n"
                + "Content-Length: " + data.length + "\r\n"
                + "Connection: close\r\n\r\n";
        out.write(head.getBytes(StandardCharsets.UTF_8));
        out.write(data);
        out.flush();
    }

    // ---------------- WebSocket ----------------

    private void handshake(Socket s, BufferedInputStream in, String key) throws IOException {
        String accept = b64(sha1((key + WS_GUID).getBytes(StandardCharsets.UTF_8)));
        String resp = "HTTP/1.1 101 Switching Protocols\r\n"
                + "Upgrade: websocket\r\n"
                + "Connection: Upgrade\r\n"
                + "Sec-WebSocket-Accept: " + accept + "\r\n\r\n";
        s.getOutputStream().write(resp.getBytes(StandardCharsets.UTF_8));
        s.getOutputStream().flush();
    }

    private class WSConn {
        final Socket socket;
        final BufferedInputStream in;
        final BlockingQueue<byte[]> outbox = new ArrayBlockingQueue<>(256);
        volatile boolean closed;
        volatile Room room;
        volatile String id = ""; // set for phones, empty for the TV

        WSConn(Socket socket, BufferedInputStream in) {
            this.socket = socket;
            this.in = in;
        }

        void readLoop() {
            List<byte[]> frags = new ArrayList<>();
            try {
                while (!closed) {
                    int b0 = in.read();
                    if (b0 < 0) break;
                    int b1 = in.read();
                    if (b1 < 0) break;
                    boolean fin = (b0 & 0x80) != 0;
                    int op = b0 & 0x0f;
                    boolean masked = (b1 & 0x80) != 0;
                    int len = b1 & 0x7f;
                    if (len == 126) {
                        len = ((in.read() & 0xff) << 8) | (in.read() & 0xff);
                    } else if (len == 127) {
                        long l = 0;
                        for (int i = 0; i < 8; i++) l = (l << 8) | (in.read() & 0xff);
                        len = (int) l;
                    }
                    byte[] mask = null;
                    if (masked) {
                        mask = readBytes(4);
                    }
                    if (len < 0 || len > 65536) break; // nothing we accept is this big
                    byte[] payload = readBytes(len);
                    if (masked) {
                        for (int i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
                    }
                    if (op == 8) {
                        close();
                        break;
                    }
                    if (op == 9) {
                        put(frame(0xA, payload));
                        continue;
                    }
                    if (op == 0xA) continue;
                    if (op == 1 || op == 2 || op == 0) {
                        frags.add(payload);
                        if (fin) {
                            ByteArrayOutputStream full = new ByteArrayOutputStream();
                            for (byte[] f : frags) full.write(f, 0, f.length);
                            frags.clear();
                            onMessage(this, new String(full.toByteArray(), StandardCharsets.UTF_8));
                        }
                    }
                }
            } catch (IOException ignored) {
            } finally {
                closed = true;
                onClose(this);
                try { socket.close(); } catch (IOException ignored) { }
            }
        }

        private byte[] readBytes(int n) throws IOException {
            byte[] b = new byte[n];
            int off = 0;
            while (off < n) {
                int r = in.read(b, off, n - off);
                if (r < 0) throw new EOFException();
                off += r;
            }
            return b;
        }

        /** Never waits: a phone that has gone dead must not hold up the TV or another phone. */
        void send(String s) {
            put(frame(0x1, s.getBytes(StandardCharsets.UTF_8)));
        }

        private void put(byte[] f) {
            if (!closed && !outbox.offer(f)) close(); // hundreds of messages behind: it is gone
        }

        void writeLoop() {
            try {
                OutputStream out = socket.getOutputStream();
                while (!closed) {
                    byte[] f = outbox.take();
                    if (f == LAST) break;
                    out.write(f); // header and content in one packet
                }
            } catch (IOException | InterruptedException ignored) {
            } finally {
                close();
            }
        }

        private byte[] frame(int op, byte[] payload) {
            int len = payload.length;
            int head = len < 126 ? 2 : len < 65536 ? 4 : 10;
            byte[] f = new byte[head + len];
            f[0] = (byte) (0x80 | op);
            if (head == 2) {
                f[1] = (byte) len;
            } else if (head == 4) {
                f[1] = 126;
                f[2] = (byte) (len >> 8);
                f[3] = (byte) len;
            } else {
                f[1] = 127;
                for (int i = 0; i < 8; i++) f[2 + i] = (byte) ((long) len >> (8 * (7 - i)));
            }
            System.arraycopy(payload, 0, f, head, len);
            return f;
        }

        /** Polite: everything sent before still arrives. */
        void finish() {
            put(frame(0x8, new byte[0]));
            put(LAST);
        }

        void close() {
            if (closed) return;
            closed = true;
            try { socket.close(); } catch (IOException ignored) { }
        }
    }

    // ---------------- protocol handling ----------------

    private void onMessage(WSConn c, String raw) {
        if (raw.length() > MAX_MSG) return;
        Map<String, Object> m = parseJsonObject(raw);
        if (m == null) return;
        String t = str(m.get("t"));
        if (t.equals("hello")) {
            if (c.room == null) hello(c, str(m.get("role")), str(m.get("room")).toUpperCase(Locale.US), str(m.get("id")));
            return;
        }
        Room room = c.room;
        if (room == null) return;
        if (!c.id.isEmpty()) {
            if (t.equals("p")) {
                if (m.get("n") instanceof Double) c.send("{\"t\":\"q\",\"n\":" + number((Double) m.get("n")) + "}");
            } else if (t.equals("i") || t.equals("a") || t.equals("l")) {
                // Adds the sender, so the TV knows which phone is speaking. Last, so a phone cannot pretend to be another one.
                String r = raw.trim();
                toTv(room, r.substring(0, r.length() - 1) + ",\"id\":\"" + c.id + "\"}");
            }
        } else if (room.display == c) {
            if (t.equals("s") || t.equals("e")) toPhones(room, raw);
            else if (t.equals("newcode")) newCode(c, room);
        }
    }

    private void hello(WSConn c, String role, String code, String id) {
        if (role.equals("display")) {
            Room room;
            WSConn old;
            synchronized (rooms) {
                room = code.isEmpty() ? null : rooms.get(code);
                if (room == null) room = createRoom(code.matches("[A-Z2-9]{4}") ? code : null);
                old = room.display;
                c.room = room;
                room.display = c;
            }
            patience(c, 0); // the TV page may stay silent as long as it likes
            if (old != null) {
                old.send("{\"t\":\"replaced\"}");
                old.finish();
            }
            welcomeTv(room);
            toPhones(room, "{\"t\":\"tv\",\"on\":true}");
        } else if (role.equals("remote")) {
            Room room = rooms.get(code);
            if (room == null) {
                // No TV here yet (both apps are just being opened)? Then the phone keeps trying by itself.
                boolean tv = false;
                for (Room r : rooms.values()) tv |= r.display != null;
                c.send(tv ? "{\"t\":\"err\",\"why\":\"code\",\"msg\":\"Code not found. Check the 4 characters on the TV.\"}"
                        : "{\"t\":\"err\",\"why\":\"wait\",\"msg\":\"Waiting for the TV.\"}");
                return;
            }
            c.id = id.matches("[A-Za-z0-9]{4,16}") ? id : Long.toHexString(Double.doubleToLongBits(Math.random())).substring(2, 12);
            c.room = room;
            patience(c, PHONE_QUIET_MS);
            WSConn old = room.phones.put(c.id, c); // the same phone on a fresh connection takes its own place back
            if (old != null) old.close();
            c.send("{\"t\":\"welcome\",\"role\":\"remote\",\"room\":\"" + room.code + "\",\"id\":\"" + c.id + "\",\"tv\":" + (room.display != null) + "}");
            sayPeers(room);
        }
    }

    /** Forget all phones: they need the new code. */
    private void newCode(WSConn tv, Room old) {
        Room room;
        synchronized (rooms) {
            old.display = null;
            rooms.remove(old.code);
            room = createRoom(null);
            tv.room = room;
            room.display = tv;
        }
        for (WSConn p : old.phones.values()) {
            p.send("{\"t\":\"err\",\"why\":\"code\",\"msg\":\"The TV has a new code.\"}");
            p.finish();
        }
        welcomeTv(room);
    }

    private void onClose(WSConn c) {
        Room room = c.room;
        if (room == null) return;
        if (room.display == c) {
            room.display = null;
            toPhones(room, "{\"t\":\"tv\",\"on\":false}");
        }
        if (!c.id.isEmpty() && room.phones.remove(c.id, c)) sayPeers(room);
        if (room.display == null && room.phones.isEmpty()) room.deadAt = System.currentTimeMillis();
    }

    private static class Room {
        final String code;
        volatile WSConn display;
        final Map<String, WSConn> phones = new ConcurrentHashMap<>(); // id -> connection
        volatile long deadAt = System.currentTimeMillis();

        Room(String code) {
            this.code = code;
        }
    }

    private Room createRoom(String code) {
        while (code == null || code.isEmpty()) {
            StringBuilder sb = new StringBuilder(4);
            for (int i = 0; i < 4; i++) sb.append(ALPHABET.charAt(random.nextInt(ALPHABET.length())));
            if (!rooms.containsKey(sb.toString())) code = sb.toString();
        }
        Room room = new Room(code);
        rooms.put(code, room);
        return room;
    }

    private static void patience(WSConn c, int ms) {
        try { c.socket.setSoTimeout(ms); } catch (SocketException ignored) { }
    }

    private static void welcomeTv(Room room) {
        String ip = localIpv4();
        toTv(room, "{\"t\":\"welcome\",\"role\":\"display\",\"room\":\"" + room.code + "\",\"ip\":" + (ip == null ? "null" : "\"" + ip + "\"") + "}");
        sayPeers(room);
    }

    private static void toTv(Room room, String msg) {
        WSConn tv = room.display;
        if (tv != null) tv.send(msg);
    }

    private static void toPhones(Room room, String msg) {
        for (WSConn p : room.phones.values()) p.send(msg);
    }

    private static void sayPeers(Room room) {
        StringBuilder ids = new StringBuilder();
        int n = 0;
        for (String id : room.phones.keySet()) ids.append(n++ == 0 ? "\"" : ",\"").append(id).append('"');
        toTv(room, "{\"t\":\"peers\",\"n\":" + n + ",\"ids\":[" + ids + "]}");
    }

    private static String number(double n) {
        return n == Math.rint(n) && Math.abs(n) < 1e15 ? Long.toString((long) n) : Double.toString(n);
    }

    private void dropOldRooms() {
        long now = System.currentTimeMillis();
        for (Room room : rooms.values()) {
            if (room.display == null && room.phones.isEmpty() && now - room.deadAt > ROOM_TTL_MS) rooms.remove(room.code);
        }
    }

    // ---------------- UDP discovery responder ----------------

    private void startDiscovery() {
        try {
            udpSocket = new DatagramSocket(DISCOVERY_UDP_PORT);
        } catch (SocketException e) {
            return; // discovery is best-effort
        }
        Thread t = new Thread(() -> {
            byte[] buf = new byte[256];
            while (running) {
                try {
                    DatagramPacket p = new DatagramPacket(buf, buf.length);
                    udpSocket.receive(p);
                    String msg = new String(p.getData(), 0, p.getLength(), StandardCharsets.UTF_8).trim();
                    if (msg.startsWith(DISCOVER_REQUEST)) {
                        String ip = localIpv4(); // only a hint: the phone uses the address this answer comes from
                        String reply = DISCOVER_REPLY_PREFIX + (ip == null ? "0.0.0.0" : ip) + " " + httpPort + " " + name;
                        byte[] rb = reply.getBytes(StandardCharsets.UTF_8);
                        udpSocket.send(new DatagramPacket(rb, rb.length, p.getAddress(), p.getPort()));
                    }
                } catch (IOException e) {
                    break;
                }
            }
        }, "br-udp");
        t.setDaemon(true);
        t.start();
    }

    /** Best guess for the home network: wired or Wi-Fi first, never virtual or phone-to-phone (p2p) links. */
    public static String localIpv4() {
        String best = null;
        int bestScore = -1;
        try {
            Enumeration<NetworkInterface> nis = NetworkInterface.getNetworkInterfaces();
            while (nis != null && nis.hasMoreElements()) {
                NetworkInterface ni = nis.nextElement();
                if (!ni.isUp() || ni.isLoopback() || ni.getName().matches("(p2p|tun|tap|ppp|docker|br-|veth|virbr|rmnet|dummy).*")) continue;
                Enumeration<InetAddress> addrs = ni.getInetAddresses();
                while (addrs.hasMoreElements()) {
                    InetAddress a = addrs.nextElement();
                    if (!(a instanceof Inet4Address) || a.isLoopbackAddress() || a.isLinkLocalAddress()) continue;
                    int score = (a.isSiteLocalAddress() ? 2 : 0) + (ni.getName().matches("(wl|eth|en).*") ? 1 : 0);
                    if (score > bestScore) {
                        best = a.getHostAddress();
                        bestScore = score;
                    }
                }
            }
        } catch (SocketException ignored) { }
        return best;
    }

    // ---------------- helpers: sha1, base64, mini JSON ----------------

    private static byte[] sha1(byte[] d) {
        try {
            return MessageDigest.getInstance("SHA-1").digest(d);
        } catch (Exception e) {
            throw new RuntimeException(e);
        }
    }

    private static final char[] B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/".toCharArray();

    private static String b64(byte[] d) {
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < d.length; i += 3) {
            int b0 = d[i] & 0xff;
            int b1 = i + 1 < d.length ? d[i + 1] & 0xff : 0;
            int b2 = i + 2 < d.length ? d[i + 2] & 0xff : 0;
            sb.append(B64[b0 >> 2]);
            sb.append(B64[((b0 & 3) << 4) | (b1 >> 4)]);
            sb.append(i + 1 < d.length ? B64[((b1 & 15) << 2) | (b2 >> 6)] : '=');
            sb.append(i + 2 < d.length ? B64[b2 & 63] : '=');
        }
        return sb.toString();
    }

    private static String str(Object o) {
        return o == null ? "" : o.toString();
    }

    /** Minimal parser for flat JSON objects: {"k": "v"|number|true|false|null, ...} */
    static Map<String, Object> parseJsonObject(String s) {
        try {
            Map<String, Object> out = new LinkedHashMap<>();
            int[] i = {0};
            skipWs(s, i);
            if (i[0] >= s.length() || s.charAt(i[0]) != '{') return null;
            i[0]++;
            skipWs(s, i);
            if (i[0] < s.length() && s.charAt(i[0]) == '}') return out;
            while (i[0] < s.length()) {
                skipWs(s, i);
                String key = parseString(s, i);
                if (key == null) return null;
                skipWs(s, i);
                if (i[0] >= s.length() || s.charAt(i[0]) != ':') return null;
                i[0]++;
                skipWs(s, i);
                Object val = parseValue(s, i);
                if (val == null && i[0] < 0) return null;
                out.put(key, val);
                skipWs(s, i);
                if (i[0] < s.length() && s.charAt(i[0]) == ',') {
                    i[0]++;
                    continue;
                }
                if (i[0] < s.length() && s.charAt(i[0]) == '}') {
                    return out;
                }
                return null;
            }
            return null;
        } catch (Exception e) {
            return null;
        }
    }

    private static void skipWs(String s, int[] i) {
        while (i[0] < s.length() && Character.isWhitespace(s.charAt(i[0]))) i[0]++;
    }

    private static String parseString(String s, int[] i) {
        if (i[0] >= s.length() || s.charAt(i[0]) != '"') return null;
        i[0]++;
        StringBuilder sb = new StringBuilder();
        while (i[0] < s.length()) {
            char c = s.charAt(i[0]++);
            if (c == '"') return sb.toString();
            if (c == '\\' && i[0] < s.length()) {
                char e = s.charAt(i[0]++);
                switch (e) {
                    case 'n': sb.append('\n'); break;
                    case 't': sb.append('\t'); break;
                    case 'r': sb.append('\r'); break;
                    default: sb.append(e);
                }
            } else {
                sb.append(c);
            }
        }
        return null;
    }

    private static Object parseValue(String s, int[] i) {
        skipWs(s, i);
        if (i[0] >= s.length()) return null;
        char c = s.charAt(i[0]);
        if (c == '"') return parseString(s, i);
        if (c == 't' && s.startsWith("true", i[0])) { i[0] += 4; return Boolean.TRUE; }
        if (c == 'f' && s.startsWith("false", i[0])) { i[0] += 5; return Boolean.FALSE; }
        if (c == 'n' && s.startsWith("null", i[0])) { i[0] += 4; return null; }
        int start = i[0];
        while (i[0] < s.length() && "-+0123456789.eE".indexOf(s.charAt(i[0])) >= 0) i[0]++;
        if (i[0] == start) { i[0] = -1; return null; }
        try {
            return Double.parseDouble(s.substring(start, i[0]));
        } catch (NumberFormatException e) {
            return null;
        }
    }

    // ---------------- JVM test entry point ----------------

    public static void main(String[] args) throws Exception {
        int port = args.length > 0 ? Integer.parseInt(args[0]) : DEFAULT_HTTP_PORT;
        File root = new File(args.length > 1 ? args[1] : "public");
        MiniServer server = new MiniServer(path -> {
            File f = new File(root, path.substring(1));
            if (!f.getCanonicalPath().startsWith(root.getCanonicalPath()) || !f.isFile()) {
                throw new IOException("not found: " + path);
            }
            byte[] data = new byte[(int) f.length()];
            try (FileInputStream fis = new FileInputStream(f)) {
                int off = 0;
                while (off < data.length) {
                    int r = fis.read(data, off, data.length - off);
                    if (r < 0) break;
                    off += r;
                }
            }
            return data;
        }, "Test TV");
        int actual = server.start(port);
        System.out.println("MiniServer listening on port " + actual + " serving " + root.getAbsolutePath());
        Thread.sleep(Long.MAX_VALUE);
    }
}
