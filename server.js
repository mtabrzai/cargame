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

const W = 1920;
const H = 1080;
const ROAD_X = 510;
const ROAD_W = 900;
const LANES = 4;
const LANE_W = ROAD_W / LANES;
const BIKE_Y = H - 170;
const BIKE_W = 76;
const BIKE_H = 140;
const CAR_W = 120;
const CAR_H = 210;
const TRUCK_W = 140;
const TRUCK_H = 320;
const COIN_R = 34;
const TICK_MS = 1000 / 60;
const ROOM_TTL_MS = 5 * 60 * 1000;
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const MAX_LIVES = 3;
const CRUISE_V = 0.55;
const INVINCIBLE_S = 1.6;
const COIN_PTS = 25;
const LEVEL_STEP = 1500;
const MAX_LEVEL = 5;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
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

function clamp(v, a, b) {
  return v < a ? a : v > b ? b : v;
}

function laneCenter(lane) {
  return ROAD_X + LANE_W * (lane + 0.5);
}

const rooms = new Map();

function createRoom(code) {
  if (!code) {
    do {
      code = Array.from({ length: 4 }, () => ALPHABET[crypto.randomInt(ALPHABET.length)]).join('');
    } while (rooms.has(code));
  }
  const room = {
    code,
    display: null,
    remotes: new Set(),
    target: 0.5,
    x: 0.5,
    vTarget: CRUISE_V,
    v: 0,
    dist: 0,
    score: 0,
    coinPts: 0,
    coins: 0,
    lives: MAX_LIVES,
    level: 1,
    status: 'lobby',
    countdown: 0,
    best: 0,
    inv: 0,
    off: 0,
    obstacles: [],
    pickups: [],
    nextCarIn: 0,
    nextCoinIn: 0,
    deadAt: 0,
  };
  rooms.set(code, room);
  return room;
}

function startGame(room) {
  room.dist = 0;
  room.score = 0;
  room.coinPts = 0;
  room.coins = 0;
  room.lives = MAX_LIVES;
  room.level = 1;
  room.x = 0.5;
  room.v = 0;
  room.inv = 0;
  room.off = 0;
  room.obstacles.length = 0;
  room.pickups.length = 0;
  room.nextCarIn = 1.0;
  room.nextCoinIn = 2.0;
  room.status = 'serve';
  room.countdown = 1.4;
  sendEvent(room, 'start');
  sendEvent(room, 'level', { lvl: 1 });
}

function scrollSpeed(room) {
  const ramp = Math.min(room.dist * 0.12, 350);
  return 380 + room.v * 950 + ramp;
}

function bikeX(room) {
  return ROAD_X + room.x * ROAD_W;
}

function spawnCarWave(room) {
  const levelBoost = Math.min(room.level - 1, 4) * 0.12;
  const maxBlocked = room.level >= 4 ? 3 : 2;
  const blocked = new Set();
  const n = 1 + (Math.random() < 0.55 + levelBoost ? 1 : 0) + (room.level >= 3 && Math.random() < 0.35 ? 1 : 0);
  for (let i = 0; i < Math.min(n, maxBlocked); i++) {
    let lane;
    do { lane = Math.floor(Math.random() * LANES); } while (blocked.has(lane));
    blocked.add(lane);
    const truck = room.level >= 2 && Math.random() < 0.18;
    room.obstacles.push({
      x: laneCenter(lane),
      y: -220,
      w: truck ? TRUCK_W : CAR_W,
      h: truck ? TRUCK_H : CAR_H,
      own: 30 + Math.random() * 90 + room.level * 12,
      c: Math.floor(Math.random() * 6),
    });
  }
}

function spawnCoin(room) {
  const lane = Math.floor(Math.random() * LANES);
  room.pickups.push({ x: laneCenter(lane), y: -80 });
}

function step(room, dt) {
  room.x += (clamp(room.target, 0, 1) - room.x) * Math.min(1, 9 * dt);
  const xMin = (BIKE_W / 2 + 8) / ROAD_W;
  room.x = clamp(room.x, xMin, 1 - xMin);
  room.v += (clamp(room.vTarget, 0, 1) - room.v) * Math.min(1, 2.2 * dt);

  if (room.status === 'serve') {
    room.countdown -= dt;
    if (room.countdown <= 0) room.status = 'play';
    return;
  }
  if (room.status !== 'play') return;

  const scroll = scrollSpeed(room);
  room.dist += scroll * dt;
  room.off += scroll * dt;
  if (room.inv > 0) room.inv -= dt;

  const newLevel = Math.min(1 + Math.floor(room.dist / LEVEL_STEP), MAX_LEVEL);
  if (newLevel !== room.level) {
    room.level = newLevel;
    sendEvent(room, 'level', { lvl: newLevel });
  }

  room.nextCarIn -= dt * (0.8 + room.v * 0.6 + (room.level - 1) * 0.15);
  if (room.nextCarIn <= 0) {
    spawnCarWave(room);
    const gap = 900 / scroll;
    room.nextCarIn = clamp(gap * (0.75 + Math.random() * 0.7), 0.4, 1.6);
  }
  room.nextCoinIn -= dt;
  if (room.nextCoinIn <= 0) {
    if (Math.random() < 0.65) spawnCoin(room);
    room.nextCoinIn = 1.6 + Math.random() * 3.5;
  }

  for (let i = room.obstacles.length - 1; i >= 0; i--) {
    const o = room.obstacles[i];
    o.y += (scroll * 0.5 + o.own) * dt;
    if (o.y - o.h > H) room.obstacles.splice(i, 1);
  }
  for (let i = room.pickups.length - 1; i >= 0; i--) {
    const c = room.pickups[i];
    c.y += scroll * dt;
    if (c.y - COIN_R > H) {
      room.pickups.splice(i, 1);
      continue;
    }
    const bx = bikeX(room);
    if (Math.abs(c.x - bx) < COIN_R + BIKE_W / 2 && Math.abs(c.y - BIKE_Y) < COIN_R + BIKE_H / 2) {
      room.pickups.splice(i, 1);
      room.coins += 1;
      room.coinPts += COIN_PTS;
      sendEvent(room, 'coin', { x: c.x, y: c.y, pts: COIN_PTS, total: room.coinPts });
    }
  }

  room.score = Math.floor(room.dist / 12) + room.coinPts;

  if (room.inv <= 0) {
    const bx = bikeX(room);
    for (let i = room.obstacles.length - 1; i >= 0; i--) {
      const o = room.obstacles[i];
      if (
        Math.abs(o.x - bx) < o.w / 2 + BIKE_W / 2 - 10 &&
        Math.abs(o.y - BIKE_Y) < o.h / 2 + BIKE_H / 2 - 12
      ) {
        room.obstacles.splice(i, 1);
        room.lives -= 1;
        room.inv = INVINCIBLE_S;
        sendEvent(room, 'crash', { x: o.x, y: o.y, lives: room.lives });
        if (room.lives <= 0) {
          room.status = 'over';
          if (room.score > room.best) room.best = room.score;
          sendEvent(room, 'over', { score: room.score, best: room.best });
        }
        break;
      }
    }
  }
}

function stateMsg(room) {
  const obs = room.obstacles.map((o) => [Math.round(o.x), Math.round(o.y), o.w, o.h, o.c]);
  const coins = room.pickups.map((c) => [Math.round(c.x), Math.round(c.y)]);
  return JSON.stringify({
    t: 's',
    st: room.status,
    sc: room.score,
    lv: room.lives,
    lvl: room.level,
    sp: Number(room.v.toFixed(3)),
    x: Number(room.x.toFixed(4)),
    lean: Number(clamp((clamp(room.target, 0, 1) - room.x) * 6, -1, 1).toFixed(3)),
    off: Math.round(room.off % 280),
    cd: Number(room.countdown.toFixed(2)),
    best: room.best,
    inv: Number(Math.max(room.inv, 0).toFixed(2)),
    coins: room.coins,
    obs,
    pk: coins,
  });
}

function sendTo(room, msg) {
  if (room.display && !room.display.closed) room.display.send(msg);
  for (const r of room.remotes) {
    if (!r.closed) r.send(msg);
  }
}

function sendEvent(room, k, data) {
  sendTo(room, JSON.stringify({ t: 'e', k, ...(data || {}) }));
}

setInterval(() => {
  const now = Date.now();
  for (const [code, room] of rooms) {
    step(room, TICK_MS / 1000);
    sendTo(room, stateMsg(room));
    if (!room.display && room.remotes.size === 0 && room.deadAt && now - room.deadAt > ROOM_TTL_MS) {
      rooms.delete(code);
    }
  }
}, TICK_MS);

wsmini.attach(server, (conn) => {
  let room = null;

  conn.on('message', (raw) => {
    let m;
    try {
      m = JSON.parse(raw);
    } catch {
      return;
    }

    if (m.t === 'hello') {
      const role = m.role;
      const code = String(m.room || '').toUpperCase();
      if (role === 'display') {
        room = (code && rooms.get(code)) || createRoom(code || null);
        if (room.display && room.display !== conn) {
          try { room.display.close(); } catch { /* ignore */ }
        }
        room.display = conn;
        room.deadAt = 0;
        conn.send(JSON.stringify({ t: 'welcome', role: 'display', room: room.code, w: W, h: H, ip: LAN_IP }));
      } else if (role === 'remote') {
        room = rooms.get(code);
        if (!room) {
          conn.send(JSON.stringify({ t: 'err', msg: 'Room not found. Check the 4-letter code on the TV.' }));
          return;
        }
        room.remotes.add(conn);
        conn.send(JSON.stringify({ t: 'welcome', role: 'remote', room: room.code, w: W, h: H }));
      }
      return;
    }

    if (!room) return;
    if (m.t === 'i' && typeof m.x === 'number' && Number.isFinite(m.x)) {
      room.target = clamp(m.x, 0, 1);
    } else if (m.t === 'v' && typeof m.v === 'number' && Number.isFinite(m.v)) {
      room.vTarget = clamp(m.v, 0, 1);
    } else if (m.t === 'a' && typeof m.a === 'string') {
      if (m.a === 'start' && (room.status === 'lobby' || room.status === 'over')) startGame(room);
      else if (m.a === 'restart' && room.status !== 'lobby') startGame(room);
    }
  });

  conn.on('close', () => {
    if (!room) return;
    if (room.display === conn) {
      room.display = null;
      room.deadAt = Date.now();
    }
    room.remotes.delete(conn);
    if (!room.display && room.remotes.size === 0) room.deadAt = Date.now();
  });
});

server.listen(PORT, HOST, () => {
  console.log(`Bike Ride running.`);
  console.log(`  Fire TV display : http://localhost:${PORT}/`);
  console.log(`  Mobile remote   : http://localhost:${PORT}/remote`);
  console.log(`  On your LAN     : replace localhost with this machine's IP, e.g. http://192.168.1.10:${PORT}/`);
});
