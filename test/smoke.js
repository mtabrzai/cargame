'use strict';

const { spawn } = require('child_process');
const http = require('http');
const path = require('path');

const PORT = 8123;
const BASE = `http://127.0.0.1:${PORT}`;
const ROAD_X = 510;
const ROAD_W = 900;

if (typeof WebSocket === 'undefined') {
  console.error('FAIL: this test needs Node >= 22 (global WebSocket).');
  process.exit(1);
}

let failures = 0;
function check(name, cond) {
  if (cond) console.log(`PASS: ${name}`);
  else { console.log(`FAIL: ${name}`); failures++; }
}

function get(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => {
      let body = '';
      res.on('data', (d) => (body += d));
      res.on('end', () => resolve({ status: res.statusCode, body }));
    }).on('error', reject);
  });
}

function wait(ms) { return new Promise((r) => setTimeout(r, ms)); }

class Client {
  constructor() {
    this.events = [];
    this.states = [];
    this.welcome = null;
    this.error = null;
    this.opened = new Promise((resolve) => { this._resolveOpen = resolve; });
    this.ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`);
    this.ws.onopen = () => this._resolveOpen();
    this.ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.t === 'welcome') this.welcome = m;
      else if (m.t === 'err') this.error = m;
      else if (m.t === 'e') this.events.push(m);
      else if (m.t === 's') this.states.push(m);
    };
  }
  send(obj) { this.ws.send(JSON.stringify(obj)); }
  lastState() { return this.states[this.states.length - 1]; }
  close() { try { this.ws.close(); } catch { /* ignore */ } }
}

async function waitFor(fn, timeoutMs, label) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (fn()) return true;
    await wait(40);
  }
  console.log(`  (timeout waiting for: ${label})`);
  return false;
}

async function main() {
  const server = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stderr.on('data', (d) => process.stderr.write(`[server] ${d}`));

  try {
    let healthy = false;
    for (let i = 0; i < 50 && !healthy; i++) {
      try {
        const r = await get(`${BASE}/healthz`);
        healthy = r.status === 200 && r.body === 'ok';
      } catch { await wait(100); }
    }
    check('server /healthz responds ok', healthy);

    const index = await get(`${BASE}/`);
    check('GET / serves the TV display page', index.status === 200 && index.body.includes('game.js'));
    const remote = await get(`${BASE}/remote`);
    check('GET /remote serves the phone remote page', remote.status === 200 && remote.body.includes('remote.js'));
    const traversal = await get(`${BASE}/../server.js`);
    check('path traversal is blocked', traversal.status === 403 || traversal.status === 404);

    const display = new Client();
    await display.opened;
    display.send({ t: 'hello', role: 'display', room: '' });
    const gotWelcome = await waitFor(() => display.welcome, 3000, 'display welcome');
    check('display gets a 4-letter room code', gotWelcome && /^[A-Z2-9]{4}$/.test(display.welcome.room));
    const code = display.welcome.room;

    const bad = new Client();
    await bad.opened;
    bad.send({ t: 'hello', role: 'remote', room: 'ZZZZ' });
    const gotErr = await waitFor(() => bad.error, 3000, 'room-not-found error');
    check('remote with unknown code gets an error', gotErr);
    bad.close();

    const phone = new Client();
    await phone.opened;
    phone.send({ t: 'hello', role: 'remote', room: code });
    const phoneWelcome = await waitFor(() => phone.welcome, 3000, 'remote welcome');
    check('remote joins the room by code', phoneWelcome && phone.welcome.room === code);

    phone.send({ t: 'a', a: 'start' });
    const playing = await waitFor(() => display.lastState() && display.lastState().st === 'play', 5000, 'status play');
    check('START begins the game (serve -> play)', playing);

    phone.send({ t: 'i', x: 0.9 });
    const steered = await waitFor(() => display.lastState() && display.lastState().x > 0.8, 3000, 'bike follows tilt input');
    check('tilt input steers the bike right (x -> 0.9)', steered);

    phone.send({ t: 'v', v: 1.0 });
    const fast = await waitFor(() => display.lastState() && display.lastState().sp > 0.8, 5000, 'speed rises');
    check('GAS input raises speed (sp -> 1)', fast);

    const scored = await waitFor(() => display.lastState() && display.lastState().sc > 20, 5000, 'score accrues');
    check('score accrues with distance', scored);

    const sawCar = await waitFor(() => display.lastState() && (display.lastState().obs || []).length > 0, 8000, 'cars spawn');
    check('traffic (cars) spawns on the road', sawCar);

    phone.send({ t: 'v', v: 0.4 });
    let crashed = false;
    const crashDeadline = Date.now() + 25000;
    while (Date.now() < crashDeadline && !crashed) {
      const s = display.lastState();
      if (s && s.st === 'play' && s.obs && s.obs.length > 0) {
        const o = s.obs.find((c) => c[1] > 300 && c[1] < 900);
        if (o) {
          const laneX = (o[0] - ROAD_X) / ROAD_W;
          phone.send({ t: 'i', x: laneX });
        }
      }
      await wait(60);
      const s2 = display.lastState();
      if (s2 && s2.lv < 3) crashed = true;
    }
    check('driving into a car costs a life', crashed);
    check('crash event was broadcast', display.events.some((e) => e.k === 'crash'));

    let over = false;
    const overDeadline = Date.now() + 40000;
    while (Date.now() < overDeadline && !over) {
      const s = display.lastState();
      if (s && s.st === 'play' && s.obs && s.obs.length > 0) {
        const o = s.obs.find((c) => c[1] > 300 && c[1] < 900);
        if (o) phone.send({ t: 'i', x: (o[0] - ROAD_X) / ROAD_W });
      }
      await wait(60);
      if (display.events.some((e) => e.k === 'over')) over = true;
    }
    check('losing all lives ends the game (over event)', over);

    phone.send({ t: 'a', a: 'restart' });
    const again = await waitFor(() => display.lastState() && display.lastState().st === 'play' && display.lastState().lv === 3, 5000, 'restart');
    check('RESTART starts a fresh run with 3 lives', again);

    display.close();
    phone.close();
  } finally {
    server.kill();
  }

  console.log(failures === 0 ? '\nALL CHECKS PASSED' : `\n${failures} CHECK(S) FAILED`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
