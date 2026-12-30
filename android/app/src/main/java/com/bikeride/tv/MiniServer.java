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
import java.util.ArrayList;
import java.util.Enumeration;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;

/**
 * Self-contained game server inside the Fire TV app (port of server.js + lib/wsmini.js).
 *
 * - HTTP: serves the bundled web app (assets/web) so the TV WebView loads http://127.0.0.1:&lt;port&gt;/
 * - WebSocket: same protocol as server.js (phone: hello|i|a, TV: hello|s|e, server: welcome|peers|tv|err), /ws or any path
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
    private final Map<String, Room> rooms = new ConcurrentHashMap<>();
    private final List<WSConn> conns = new CopyOnWriteArrayList<>();
    private ServerSocket serverSocket;
    private DatagramSocket udpSocket;
    private ScheduledExecutorService ticker;
    private volatile boolean running;
    private int httpPort = -1;

    public MiniServer(AssetSource assets) {
        this.assets = assets;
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
                conn.readLoop();
                conns.remove(conn);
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
        if (p.equals("/healthz")) {
            writeHttp(out, 200, "text/plain", "ok".getBytes(StandardCharsets.UTF_8));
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
        volatile boolean closed;
        volatile Room room;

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
                        sendFrame(0xA, payload);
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

        synchronized void send(String s) {
            if (closed) return;
            try {
                sendFrame(0x1, s.getBytes(StandardCharsets.UTF_8));
            } catch (IOException e) {
                close();
            }
        }

        private synchronized void sendFrame(int op, byte[] payload) throws IOException {
            OutputStream out = socket.getOutputStream();
            int len = payload.length;
            if (len < 126) {
                out.write(0x80 | op);
                out.write(len);
            } else if (len < 65536) {
                out.write(0x80 | op);
                out.write(126);
                out.write((len >> 8) & 0xff);
                out.write(len & 0xff);
            } else {
                out.write(0x80 | op);
                out.write(127);
                for (int i = 7; i >= 0; i--) out.write((int) ((len >> (8 * i)) & 0xff));
            }
            out.write(payload);
            out.flush();
        }

        void close() {
            if (closed) return;
            closed = true;
            try {
                sendFrame(0x8, new byte[0]);
            } catch (IOException ignored) { }
            try { socket.close(); } catch (IOException ignored) { }
        }
    }

    // ---------------- protocol handling ----------------

    private void onMessage(WSConn c, String raw) {
        if (raw.length() > MAX_MSG) return;
        Map<String, Object> m = parseJsonObject(raw);
        if (m == null) return;
        Object t = m.get("t");
        if ("hello".equals(t)) {
            if (c.room == null) hello(c, str(m.get("role")), str(m.get("room")).toUpperCase(Locale.US));
            return;
        }
        Room room = c.room;
        if (room == null) return;
        if (room.display == c) {
            if ("s".equals(t) || "e".equals(t)) toPhones(room, raw);
        } else if (room.remotes.contains(c)) {
            if ("i".equals(t) || "a".equals(t)) toTv(room, raw);
        }
    }

    private void hello(WSConn c, String role, String code) {
        if ("display".equals(role)) {
            Room room = code.isEmpty() ? null : rooms.get(code);
            if (room == null) room = createRoom(code.matches("[A-Z2-9]{4}") ? code : null);
            WSConn old = room.display;
            room.display = c;
            c.room = room;
            if (old != null && old != c) old.close();
            String ip = localIpv4();
            c.send("{\"t\":\"welcome\",\"role\":\"display\",\"room\":\"" + room.code + "\",\"ip\":\"" + (ip == null ? "" : ip) + "\"}");
            sayPeers(room);
            toPhones(room, "{\"t\":\"tv\",\"on\":true}");
        } else if ("remote".equals(role)) {
            Room room = rooms.get(code);
            if (room == null) {
                c.send("{\"t\":\"err\",\"msg\":\"Room not found. Check the 4-letter code on the TV.\"}");
                return;
            }
            room.remotes.add(c);
            c.room = room;
            c.send("{\"t\":\"welcome\",\"role\":\"remote\",\"room\":\"" + room.code + "\"}");
            sayPeers(room);
        }
    }

    private void onClose(WSConn c) {
        Room room = c.room;
        if (room == null) return;
        if (room.display == c) {
            room.display = null;
            toPhones(room, "{\"t\":\"tv\",\"on\":false}");
        }
        if (room.remotes.remove(c)) sayPeers(room);
        if (room.display == null && room.remotes.isEmpty()) room.deadAt = System.currentTimeMillis();
    }

    private static class Room {
        final String code;
        volatile WSConn display;
        final Set<WSConn> remotes = ConcurrentHashMap.newKeySet();
        volatile long deadAt = System.currentTimeMillis();

        Room(String code) {
            this.code = code;
        }
    }

    private Room createRoom(String code) {
        while (code == null || code.isEmpty()) {
            StringBuilder sb = new StringBuilder(4);
            for (int i = 0; i < 4; i++) sb.append(ALPHABET.charAt((int) (Math.random() * ALPHABET.length())));
            if (!rooms.containsKey(sb.toString())) code = sb.toString();
        }
        Room room = new Room(code);
        rooms.put(code, room);
        return room;
    }

    private static void toTv(Room room, String msg) {
        WSConn tv = room.display;
        if (tv != null) tv.send(msg);
    }

    private static void toPhones(Room room, String msg) {
        for (WSConn r : room.remotes) r.send(msg);
    }

    private static void sayPeers(Room room) {
        toTv(room, "{\"t\":\"peers\",\"n\":" + room.remotes.size() + "}");
    }

    private void dropOldRooms() {
        long now = System.currentTimeMillis();
        for (Room room : rooms.values()) {
            if (room.display == null && room.remotes.isEmpty() && now - room.deadAt > ROOM_TTL_MS) rooms.remove(room.code);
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
                        String ip = localIpv4();
                        if (ip == null) continue;
                        String reply = DISCOVER_REPLY_PREFIX + ip + " " + httpPort + " Bike Ride TV";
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

    public static String localIpv4() {
        try {
            Enumeration<NetworkInterface> nis = NetworkInterface.getNetworkInterfaces();
            while (nis != null && nis.hasMoreElements()) {
                NetworkInterface ni = nis.nextElement();
                if (!ni.isUp() || ni.isLoopback()) continue;
                Enumeration<InetAddress> addrs = ni.getInetAddresses();
                while (addrs.hasMoreElements()) {
                    InetAddress a = addrs.nextElement();
                    if (a instanceof Inet4Address && !a.isLoopbackAddress()) {
                        return a.getHostAddress();
                    }
                }
            }
        } catch (SocketException ignored) { }
        return null;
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
        });
        int actual = server.start(port);
        System.out.println("MiniServer listening on port " + actual + " serving " + root.getAbsolutePath());
        Thread.sleep(Long.MAX_VALUE);
    }
}
