'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');
const wsmini = require('./lib/wsmini');

function lanIPv4() {
  for (const ifaces of Object.values(os.networkInterfaces())) {
    for (const i of ifaces || []) {
      if (i && i.family === 'IPv4' && !i.internal) return i.address;
    }
  }
  return null;
}
const LAN_IP = lanIPv4();

const PORT = Number(process.env.PORT || 8080);
const HOST = process.env.HOST || '0.0.0.0';
const PUBLIC_DIR = path.join(__dirname, 'public');

const ROOM_TTL_MS = 5 * 60 * 1000;
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const MAX_MSG = 2048;
const FROM_PHONE = new Set(['i', 'a']);      // steering + brake, buttons
const FROM_TV = new Set(['s', 'e']);         // game state, events (crash, coin...)

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.jpg': 'image/jpeg',
};

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/healthz') {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('ok');
    return;
  }
  let p = decodeURIComponent(url.pathname);
  if (p === '/') p = '/index.html';
  else if (!path.extname(p)) p += '.html';
  const file = path.normalize(path.join(PUBLIC_DIR, p));
  if (!file.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    res.end('forbidden');
    return;
  }
  fs.readFile(file, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('not found');
      return;
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-store',
    });
    res.end(data);
  });
});

// The game itself runs on the TV page. This server only pairs a TV with phones by room code
// and passes their messages on. MiniServer.java (inside the Fire TV app) does exactly the same.
const rooms = new Map();

function createRoom(code) {
  if (!code) {
    do {
      code = Array.from({ length: 4 }, () => ALPHABET[crypto.randomInt(ALPHABET.length)]).join('');
    } while (rooms.has(code));
  }
  const room = { code, display: null, remotes: new Set(), deadAt: Date.now() };
  rooms.set(code, room);
  return room;
}

const toTv = (room, msg) => { if (room.display && !room.display.closed) room.display.send(msg); };
const toPhones = (room, msg) => { for (const r of room.remotes) if (!r.closed) r.send(msg); };
const sayPeers = (room) => toTv(room, JSON.stringify({ t: 'peers', n: room.remotes.size }));

setInterval(() => {
  const now = Date.now();
  for (const [code, room] of rooms) {
    if (!room.display && room.remotes.size === 0 && now - room.deadAt > ROOM_TTL_MS) rooms.delete(code);
  }
}, 30000).unref();

wsmini.attach(server, (conn) => {
  let room = null;
  let role = '';

  conn.on('message', (raw) => {
    if (typeof raw !== 'string' || raw.length > MAX_MSG) return;
    let m;
    try { m = JSON.parse(raw); } catch { return; }
    if (!m || typeof m !== 'object') return;

    if (m.t === 'hello') {
      if (room) return;
      const code = String(m.room || '').toUpperCase();
      if (m.role === 'display') {
        room = rooms.get(code) || createRoom(/^[A-Z2-9]{4}$/.test(code) ? code : null);
        role = 'display';
        const old = room.display;
        room.display = conn;
        if (old && old !== conn) old.close();
        conn.send(JSON.stringify({ t: 'welcome', role, room: room.code, ip: LAN_IP }));
        sayPeers(room);
        toPhones(room, JSON.stringify({ t: 'tv', on: true }));
      } else if (m.role === 'remote') {
        const found = rooms.get(code);
        if (!found) {
          conn.send(JSON.stringify({ t: 'err', msg: 'Room not found. Check the 4-letter code on the TV.' }));
          return;
        }
        room = found;
        role = 'remote';
        room.remotes.add(conn);
        conn.send(JSON.stringify({ t: 'welcome', role, room: room.code }));
        sayPeers(room);
      }
      return;
    }

    if (!room) return;
    if (role === 'remote' && FROM_PHONE.has(m.t)) toTv(room, raw);
    else if (role === 'display' && room.display === conn && FROM_TV.has(m.t)) toPhones(room, raw);
  });

  conn.on('close', () => {
    if (!room) return;
    if (room.display === conn) {
      room.display = null;
      toPhones(room, JSON.stringify({ t: 'tv', on: false }));
    }
    if (room.remotes.delete(conn)) sayPeers(room);
    if (!room.display && room.remotes.size === 0) room.deadAt = Date.now();
  });
});

server.listen(PORT, HOST, () => {
  console.log(`Bike Ride running.`);
  console.log(`  Fire TV display : http://localhost:${PORT}/`);
  console.log(`  Mobile remote   : http://localhost:${PORT}/remote`);
  console.log(`  On your LAN     : replace localhost with this machine's IP, e.g. http://192.168.1.10:${PORT}/`);
});
