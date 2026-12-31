'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const wsmini = require('./lib/wsmini');
const discovery = require('./lib/discovery');

const PORT = Number(process.env.PORT || 8080);
const HOST = process.env.HOST || '0.0.0.0';
const PUBLIC_DIR = path.join(__dirname, 'public');

const ROOM_TTL_MS = 5 * 60 * 1000;
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const MAX_MSG = 2048;
const PHONE_QUIET_MS = 6000;                 // phones say hello twice a second; after this long one is gone
const FROM_PHONE = new Set(['i', 'a', 'l']); // steering + brake, buttons, how good the link is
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
  let url;
  let p;
  try {
    url = new URL(req.url, 'http://localhost');
    p = decodeURIComponent(url.pathname);
  } catch {
    res.writeHead(400);
    res.end('bad address');
    return;
  }
  if (url.pathname === '/healthz') {          // also how a phone checks whether the TV can be reached again
    res.writeHead(200, { 'Content-Type': 'text/plain', Connection: 'close' });
    res.end('ok');
    return;
  }
  if (url.pathname === '/tv') {               // how a phone knows this really is the game
    res.writeHead(200, { 'Content-Type': 'text/plain', 'Content-Length': discovery.REPLY.trim().length, Connection: 'close' });
    res.end(discovery.REPLY.trim());
    return;
  }
  if (p === '/') p = '/index.html';
  else if (!path.extname(p)) p += '.html';
  const file = path.normalize(path.join(PUBLIC_DIR, p));
  if (!file.startsWith(PUBLIC_DIR + path.sep)) {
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
const json = JSON.stringify;

function createRoom(code) {
  if (!code) {
    do {
      code = Array.from({ length: 4 }, () => ALPHABET[crypto.randomInt(ALPHABET.length)]).join('');
    } while (rooms.has(code));
  }
  const room = { code, display: null, phones: new Map(), deadAt: Date.now() };   // phones: id -> connection
  rooms.set(code, room);
  return room;
}

const toTv = (room, msg) => { if (room.display) room.display.send(msg); };
const toPhones = (room, msg) => { for (const p of room.phones.values()) p.send(msg); };
const sayPeers = (room) => toTv(room, json({ t: 'peers', n: room.phones.size, ids: [...room.phones.keys()] }));
const welcomeTv = (room) => { room.display.send(json({ t: 'welcome', role: 'display', room: room.code, ip: discovery.lanIPv4() })); sayPeers(room); };
// Adds the sender, so the TV knows which phone is speaking. Last, so a phone cannot pretend to be another one.
const from = (raw, id) => `${raw.trim().slice(0, -1)},"id":"${id}"}`;

setInterval(() => {
  const now = Date.now();
  for (const [code, room] of rooms) {
    for (const p of room.phones.values()) if (now - p.seen > PHONE_QUIET_MS) p.kill();
    if (!room.display && room.phones.size === 0 && now - room.deadAt > ROOM_TTL_MS) rooms.delete(code);
  }
}, 1000).unref();

wsmini.attach(server, (conn) => {
  let room = null;
  let id = '';                                // set for phones, empty for the TV

  conn.on('message', (raw) => {
    if (typeof raw !== 'string' || raw.length > MAX_MSG) return;
    let m;
    try { m = JSON.parse(raw); } catch { return; }
    if (!m || typeof m !== 'object' || Array.isArray(m)) return;

    if (m.t === 'hello') {
      if (room) return;
      const code = String(m.room || '').toUpperCase();
      if (m.role === 'display') {
        room = rooms.get(code) || createRoom(/^[A-Z2-9]{4}$/.test(code) ? code : null);
        const old = room.display;
        room.display = conn;
        if (old) { old.send(json({ t: 'replaced' })); old.close(); }
        welcomeTv(room);
        toPhones(room, json({ t: 'tv', on: true }));
      } else if (m.role === 'remote') {
        const found = rooms.get(code);
        if (!found) {
          // No TV here yet (both apps are just being opened)? Then the phone keeps trying by itself.
          const tv = [...rooms.values()].some((r) => r.display);
          conn.send(json({ t: 'err', why: tv ? 'code' : 'wait', msg: tv ? 'Code not found. Check the 4 characters on the TV.' : 'Waiting for the TV.' }));
          return;
        }
        room = found;
        id = /^[A-Za-z0-9]{4,16}$/.test(m.id) ? m.id : crypto.randomBytes(5).toString('hex');
        const old = room.phones.get(id);
        room.phones.set(id, conn);            // the same phone on a fresh connection takes its own place back
        if (old) old.kill();
        conn.send(json({ t: 'welcome', role: 'remote', room: room.code, id, tv: !!room.display }));
        sayPeers(room);
      }
      return;
    }

    if (!room) return;
    if (id) {
      if (m.t === 'p') { if (Number.isFinite(m.n)) conn.send(`{"t":"q","n":${m.n}}`); }
      else if (FROM_PHONE.has(m.t)) toTv(room, from(raw, id));
    } else if (room.display === conn) {
      if (FROM_TV.has(m.t)) toPhones(room, raw);
      else if (m.t === 'newcode') {           // forget all phones
        const old = room;
        old.display = null;
        rooms.delete(old.code);
        for (const p of [...old.phones.values()]) { p.send(json({ t: 'err', why: 'code', msg: 'The TV has a new code.' })); p.close(); }
        room = createRoom();
        room.display = conn;
        welcomeTv(room);
      }
    }
  });

  conn.on('close', () => {
    if (!room) return;
    if (room.display === conn) {
      room.display = null;
      toPhones(room, json({ t: 'tv', on: false }));
    }
    if (id && room.phones.get(id) === conn) { room.phones.delete(id); sayPeers(room); }
    if (!room.display && room.phones.size === 0) room.deadAt = Date.now();
  });
});

server.listen(PORT, HOST, () => {
  if (HOST !== '127.0.0.1') discovery.answer(PORT);   // lets the phone app find this computer, like it finds the TV
  console.log('Bike Ride running.');
  console.log(`  Fire TV display : http://localhost:${PORT}/`);
  console.log(`  Mobile remote   : http://localhost:${PORT}/remote`);
  console.log(`  On your LAN     : replace localhost with this machine's IP, e.g. http://192.168.1.10:${PORT}/`);
});
