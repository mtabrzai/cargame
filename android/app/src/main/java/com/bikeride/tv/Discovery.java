package com.bikeride.tv;

import java.io.IOException;
import java.io.InputStream;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.InterfaceAddress;
import java.net.NetworkInterface;
import java.net.Socket;
import java.net.SocketException;
import java.net.SocketTimeoutException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Enumeration;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

/**
 * How the phone finds the TV without anyone typing an address:
 * 1. the TV used last time, if it still answers
 * 2. ask everyone on the Wi-Fi: "BIKERIDE_DISCOVER 1" to UDP 8772, a TV answers "BIKERIDE 1 &lt;ip&gt; &lt;port&gt; &lt;name&gt;"
 * 3. some routers block that question: then knock on every address of the home network
 * The room code is never part of any of this.
 *
 * Pure Java (no android.* imports) so it is tested on a computer. Call from a background thread.
 */
public final class Discovery {

    public static class TvInfo {
        public final String ip;
        public final int port;
        public final String name;

        public TvInfo(String ip, int port, String name) {
            this.ip = ip;
            this.port = port;
            this.name = name;
        }

        public String address() {
            return ip + ":" + port;
        }

        @Override
        public String toString() {
            return name + "  (" + address() + ")";
        }
    }

    private Discovery() {
    }

    /**
     * One round of looking.
     *
     * @param last  "ip:port" of the TV used last time, or null
     * @param round 0, 1, 2...: every third round also knocks on every address
     */
    public static List<TvInfo> look(String last, int round) throws IOException {
        TvInfo known = parse(last);
        if (known != null && isTv(known.ip, known.port, 400)) return Collections.singletonList(known);
        List<TvInfo> knocked = Collections.synchronizedList(new ArrayList<>());
        if (round % 3 != 1) return probe(1200, true, knocked);
        Thread knocking = new Thread(() -> knocked.addAll(sweep(MiniServer.DEFAULT_HTTP_PORT)), "br-knock");
        knocking.setDaemon(true);
        knocking.start(); // and keep asking meanwhile
        List<TvInfo> found = probe(3000, true, knocked);
        return found.isEmpty() ? new ArrayList<>(knocked) : found;
    }

    /** Every TV on the Wi-Fi, for choosing one. */
    public static List<TvInfo> everyone() throws IOException {
        List<TvInfo> found = probe(1500, false, Collections.emptyList());
        return found.isEmpty() ? sweep(MiniServer.DEFAULT_HTTP_PORT) : found;
    }

    /** "192.168.1.10", "192.168.1.10:8080" or "http://192.168.1.10:8080/remote"; null if it is not an address. */
    public static TvInfo parse(String text) {
        if (text == null) return null;
        String s = text.trim().replaceFirst("^[a-zA-Z]+://", "").replaceFirst("/.*$", "");
        if (!s.matches("[A-Za-z0-9.-]+(:\\d{1,5})?")) return null;
        int colon = s.indexOf(':');
        int port = colon < 0 ? MiniServer.DEFAULT_HTTP_PORT : Integer.parseInt(s.substring(colon + 1));
        if (port < 1 || port > 65535) return null;
        return new TvInfo(colon < 0 ? s : s.substring(0, colon), port, "Bike Ride TV");
    }

    /** Is the game really running there? Quick to say no. */
    public static boolean isTv(String host, int port, int timeoutMs) {
        try (Socket s = new Socket()) {
            s.connect(new InetSocketAddress(host, port), timeoutMs);
            s.setSoTimeout(Math.max(timeoutMs, 600));
            s.getOutputStream().write(("GET /tv HTTP/1.1\r\nHost: " + host + "\r\nConnection: close\r\n\r\n").getBytes(StandardCharsets.US_ASCII));
            InputStream in = s.getInputStream();
            byte[] buf = new byte[1024];
            int n = 0;
            int r;
            while (n < buf.length && (r = in.read(buf, n, buf.length - n)) > 0) n += r;
            String answer = new String(buf, 0, n, StandardCharsets.US_ASCII);
            return answer.startsWith("HTTP/1.1 200") && answer.indexOf(MiniServer.DISCOVER_REPLY_PREFIX.trim()) > answer.indexOf("\r\n\r\n");
        } catch (IOException | IllegalArgumentException e) {
            return false;
        }
    }

    /** Asks everyone on the Wi-Fi. With hurry, returns a moment after the first answer. Stops when others found one. */
    static List<TvInfo> probe(int timeoutMs, boolean hurry, List<TvInfo> others) throws IOException {
        Map<String, TvInfo> found = new LinkedHashMap<>();
        byte[] ask = MiniServer.DISCOVER_REQUEST.getBytes(StandardCharsets.UTF_8);
        byte[] buf = new byte[512];
        try (DatagramSocket sock = new DatagramSocket()) {
            sock.setBroadcast(true);
            sock.setSoTimeout(100);
            long end = System.currentTimeMillis() + timeoutMs;
            long askAt = 0;
            for (long now; (now = System.currentTimeMillis()) < end && others.isEmpty(); ) {
                if (now >= askAt) { // Wi-Fi easily loses this kind of message, so keep asking
                    askAt = now + 300;
                    for (InetAddress to : everyAddress()) {
                        try {
                            sock.send(new DatagramPacket(ask, ask.length, to, MiniServer.DISCOVERY_UDP_PORT));
                        } catch (IOException ignored) { }
                    }
                }
                DatagramPacket p = new DatagramPacket(buf, buf.length);
                try {
                    sock.receive(p);
                } catch (SocketTimeoutException e) {
                    continue;
                }
                String line = new String(p.getData(), 0, p.getLength(), StandardCharsets.UTF_8).trim();
                String[] f = line.split("\\s+", 5);
                if (!line.startsWith(MiniServer.DISCOVER_REPLY_PREFIX) || f.length < 4) continue;
                try {
                    // Use the address the answer came from: that one surely works. A TV with both cable and Wi-Fi answers
                    // from two addresses but always names the same one, so that tells us it is one TV, not two.
                    String ip = p.getAddress().getHostAddress();
                    TvInfo tv = new TvInfo(ip, Integer.parseInt(f[3]), f.length > 4 ? f[4] : "Bike Ride TV");
                    String same = (f[2].equals("0.0.0.0") ? ip : f[2]) + ":" + tv.port;
                    if (!found.containsKey(same) && hurry) end = Math.min(end, System.currentTimeMillis() + 250);
                    if (!found.containsKey(same) || ip.equals(f[2])) found.put(same, tv);
                } catch (NumberFormatException ignored) { }
            }
        }
        return new ArrayList<>(found.values());
    }

    private static Set<InetAddress> everyAddress() throws IOException {
        Set<InetAddress> to = new LinkedHashSet<>();
        to.add(InetAddress.getByName("255.255.255.255"));
        try {
            Enumeration<NetworkInterface> nis = NetworkInterface.getNetworkInterfaces();
            while (nis != null && nis.hasMoreElements()) {
                NetworkInterface ni = nis.nextElement();
                if (!ni.isUp() || ni.isLoopback()) continue;
                for (InterfaceAddress a : ni.getInterfaceAddresses()) if (a.getBroadcast() != null) to.add(a.getBroadcast());
            }
        } catch (SocketException ignored) { }
        return to;
    }

    /** Knocks on all 254 addresses next to our own. Takes about 2 seconds. */
    public static List<TvInfo> sweep(int port) {
        String own = MiniServer.localIpv4();
        if (own == null) return new ArrayList<>();
        return sweep(own.substring(0, own.lastIndexOf('.') + 1), own, port);
    }

    static List<TvInfo> sweep(String net, String own, int port) {
        List<TvInfo> found = Collections.synchronizedList(new ArrayList<>());
        ExecutorService pool = Executors.newFixedThreadPool(32);
        for (int i = 1; i < 255; i++) {
            String ip = net + i;
            if (ip.equals(own)) continue;
            pool.execute(() -> {
                if (isTv(ip, port, 250)) found.add(new TvInfo(ip, port, "Bike Ride TV"));
            });
        }
        pool.shutdown();
        try {
            pool.awaitTermination(5, TimeUnit.SECONDS);
        } catch (InterruptedException ignored) { }
        pool.shutdownNow();
        return new ArrayList<>(found);
    }

    // ---------------- JVM test entry point: prints what a phone would find ----------------

    public static void main(String[] args) throws Exception {
        long t = System.currentTimeMillis();
        List<TvInfo> waited = new ArrayList<>();
        for (int round = 0; args[0].equals("wait") && waited.isEmpty(); round++) waited = look(null, round);
        List<TvInfo> found = args[0].equals("wait") ? waited : args[0].equals("sweep") ? sweep(args[1], "", Integer.parseInt(args[2]))
                : args[0].equals("everyone") ? everyone() : look(args.length > 1 ? args[1] : null, 0);
        System.out.println(found.size() + " " + (System.currentTimeMillis() - t) + " " + found);
        System.exit(0);
    }
}
