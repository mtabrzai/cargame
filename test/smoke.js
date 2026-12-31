'use strict';
// Phone <-> TV link, over real connections. The phone side is the real thing (public/link.js), its traffic goes
// through a simulated bad Wi-Fi, and everything runs twice: against the Node server and against the server
// inside the Fire TV app (plain Java, so it runs on a computer too).
const { spawn, spawnSync } = require('child_process');
const fs = require('fs'), http = require('http'), net = require('net'), os = require('os'), path = require('path');
const { T, PhoneLink, Cockpit } = require('../public/link.js'), badWifi = require('./badwifi.js');
const ROOT = path.join(__dirname, '..');
if (typeof WebSocket === 'undefined') { console.error('FAIL: this test needs Node 22 or newer (WebSocket).'); process.exit(1); }
let fails = 0;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
// Milliseconds until something is true, or null if it never was
const until = async (fn, ms) => { const t = Date.now(); while (Date.now() - t < (ms || 3000)) { if (fn()) return Date.now() - t; await wait(5); } return fn() ? ms : null; };
const get = (url) => new Promise((res, rej) => http.get(url, (r) => { let b = ''; r.on('data', (d) => (b += d)); r.on('end', () => res({ status: r.statusCode, body: b, type: r.headers['content-type'] })); }).on('error', rej));

class Client {                                                 // speaks the raw protocol
  constructor(port) { this.got = []; this.closed = false; this.ws = new WebSocket(`ws://127.0.0.1:${port}/ws`); this.open = new Promise((r) => { this.ws.onopen = r; }); this.ws.onmessage = (e) => { const m = JSON.parse(e.data); this.got.push(m); if (this.on) this.on(m); }; this.ws.onclose = () => { this.closed = true; }; this.ws.onerror = () => {}; }
  send(o) { this.ws.send(typeof o === 'string' ? o : JSON.stringify(o)); }
  find(t, f) { return this.got.find((m) => m.t === t && (!f || f(m))); }
  last(t) { return [...this.got].reverse().find((m) => m.t === t); }
}
async function tvPage(port, room) {                            // what the TV page does, without the 3D
  const c = new Client(port); await c.open; c.send({ t: 'hello', role: 'display', room: room || '' });
  c.cockpit = new Cockpit(); c.x = 0; c.paused = null; c.riding = false;
  c.on = (m) => {
    if (m.t === 'peers') c.cockpit.set(m.ids);
    if (m.t === 'i' && c.cockpit.hear(m.id)) { c.x = m.x; c.at = Date.now(); if (c.paused) { c.back = Date.now(); c.paused = null; } }
  };
  c.timer = setInterval(() => { if (c.closed) { clearInterval(c.timer); return; } if (c.riding && !c.paused && c.cockpit.quiet(1 / 60)) c.paused = Date.now(); }, 1000 / 60);
  c.state = setInterval(() => { if (c.closed) clearInterval(c.state); else c.send({ t: 's', st: 'ride' }); }, 100);
  await until(() => c.find('welcome')); c.code = c.find('welcome').room; return c;
}
function phone(port, id) {                                     // the real link code of the phone page
  const p = { states: [], got: [], away: false, knocks: 0 };
  p.link = new PhoneLink({ base: `http://127.0.0.1:${port}`, id, hidden: () => p.away, fetch: (...a) => { p.knocks++; return fetch(...a); }, change: (s) => { if (p.states[p.states.length - 1] !== s) p.states.push(s); }, message: (m) => p.got.push(m) });
  p.hold = (f) => { p.timer = setInterval(() => p.link.steer(f(), 0), 20); };
  p.stop = () => { clearInterval(p.timer); p.link.stop(); }; return p;
}

async function suite(label, port, start) {
  const check = (name, ok, info) => { console.log(`${ok ? 'PASS' : 'FAIL'}: [${label}] ${name}${info !== undefined ? `  (${info})` : ''}`); if (!ok) fails++; };
  const base = `http://127.0.0.1:${port}`; let proc = start(); const wifi = badWifi(port + 1, port); await wifi.ready;
  const up = async () => { for (let i = 0; i < 100; i++) { try { if ((await get(`${base}/healthz`)).body === 'ok') return true; } catch { await wait(50); } } return false; };
  const all = [];
  try {
    const started = await up(); check('T7 server starts', started); if (!started) return;
    const pages = await Promise.all(['/', '/remote', '/remote?room=ABCD', '/vendor/three.min.js', '/img/coast.jpg', '/link.js', '/tv', '/../server.js', '/nope', '/%'].map((p) => get(base + p).catch(() => ({ status: 400 }))));
    check('T7 serves the TV page, phone page, 3D library and pictures', pages.slice(0, 7).every((p) => p.status === 200) && pages[4].type === 'image/jpeg' && pages[6].body.startsWith('BIKERIDE 1'));
    check('T7 does not serve anything else, and survives odd requests', pages[7].status >= 400 && pages[8].status === 404 && (await get(`${base}/healthz`)).body === 'ok');

    // ---- pairing
    let early = phone(port + 1, 'early00001'); all.push(early); early.link.join(['WAIT']);
    check('S1 phone opened before the TV just waits for it', await until(() => early.link.state === 'wait') !== null);
    let tv = await tvPage(port, 'WAIT');
    check('S1 and connects by itself when the TV is there', await until(() => early.link.state === 'on', 3000) !== null && tv.code === 'WAIT'); early.stop();
    await until(() => tv.last('peers').n === 0);
    const bad = phone(port + 1, 'wrong00001'); bad.link.join(['ZZZZ']);
    check('T3 wrong code: the phone asks for the right one', await until(() => bad.link.state === 'code') !== null && /not found/i.test(bad.link.why)); bad.stop();
    const raw = new Client(port); await raw.open; raw.send({ t: 'a', a: 'start' }); await wait(50);
    check('T3 an unpaired phone cannot control the game', !tv.find('a')); raw.ws.close();
    const a = phone(port + 1, 'phoneA0001'); all.push(a); a.link.join(['ZZZZ', tv.code]);
    check('T3 right code pairs, even if an older code is tried first', await until(() => a.link.state === 'on') !== null && await until(() => tv.last('peers').ids.join() === 'phoneA0001') !== null);
    a.link.press('start'); a.link.steer(-0.5, 1);
    check('T3 steering, brake and buttons reach the TV with the name of the phone', await until(() => tv.find('i', (m) => m.x === -0.5 && m.b === 1 && m.id === 'phoneA0001')) !== null && await until(() => tv.find('a', (m) => m.id === 'phoneA0001')) !== null);
    a.link.raw({ t: 'i', x: 0.9, b: 0, id: 'someoneelse' });
    check('T3 a phone cannot pretend to be another one', await until(() => tv.find('i', (m) => m.x === 0.9)) !== null && tv.find('i', (m) => m.x === 0.9).id === 'phoneA0001');
    tv.send({ t: 'e', k: 'crash' }); check('T3 speed and crash events reach the phone', await until(() => a.got.some((m) => m.t === 's') && a.got.some((m) => m.t === 'e')) !== null);
    a.link.raw({ t: 's', st: 'fake' }); a.link.ws.send('{broken'); a.link.ws.send('[]'); a.link.ws.send('7'); a.link.raw({ t: 'i', x: 0, pad: 'x'.repeat(4000) }); await until(() => a.link.steer(0.25, 0));
    check('T3 bad messages are ignored', await until(() => tv.find('i', (m) => m.x === 0.25)) !== null && !tv.find('s') && !tv.find('i', (m) => m.pad));
    check('S10 the phone knows how good the link is', await until(() => a.link.signal(), 2000) !== null && a.link.signal().level === 'good', JSON.stringify(a.link.signal()));

    // ---- a ride over bad Wi-Fi
    const t0 = Date.now(); a.hold(() => (Date.now() - t0) / 1e6); tv.riding = true; await wait(400);   // "steers" with the time, so its age can be read back
    const age = () => Date.now() - t0 - tv.x * 1e6;
    wifi.set({ delay: 5, jitter: 40 }); let worst = 0; for (let i = 0; i < 100; i++) { await wait(10); if (i > 10) worst = Math.max(worst, age()); }
    check('S4 on jumpy Wi-Fi the TV is never far behind the hand', worst < 170 && !tv.paused, `at most ${worst.toFixed(0)} ms old`);
    wifi.set({ delay: 0, jitter: 0, hiccup: true }); await wait(550); wifi.set({ hiccup: false }); await wait(60);
    check('S4 after a half-second hiccup the bike follows the newest position at once', age() < 70 && !tv.paused, `${age().toFixed(0)} ms old`);

    const states = a.states.length; wifi.set({ drop: true }); const gone = Date.now();
    const p = await until(() => tv.paused, 4000); check('S5 signal vanishes without warning: the ride pauses', p !== null && p < 1500, p === null ? 'never' : `after ${p} ms`);
    const l = await until(() => a.link.state === 'lost', 4000); check('S5 the phone notices too', l !== null && Date.now() - gone < 2600);
    a.link.press('resume'); await wait(2500); check('S5 it stays paused while the signal is away', !!tv.paused && a.link.state === 'lost');
    const n = tv.got.length; wifi.set({ drop: false }); const r = await until(() => a.link.state === 'on' && !tv.paused, 6000);
    check('S6 signal back: phone reconnects and steers again', r !== null && r < 2000, r === null ? 'never' : `after ${r} ms`);
    check('S11 a button pressed meanwhile still counts', await until(() => tv.got.slice(n).some((m) => m.t === 'a' && m.a === 'resume')) !== null);
    check('S6 it is still one phone, not two', await until(() => tv.last('peers').n === 1) !== null && a.states.slice(states).join() === 'lost,on', a.states.slice(states).join());

    a.states.length = 0; const cutAt = Date.now(); wifi.set({ cut: true }); const q = await until(() => a.states.join() === 'lost,on' && tv.at > cutAt + 5 && Date.now() - tv.at < 60, 3000);
    check('T4 a cleanly dropped connection is back at once', q !== null && q < 1000 && !tv.paused, `${q} ms, the ride never paused`);

    // ---- a dead phone must not slow anyone down
    const dead = net.connect(port, '127.0.0.1'); dead.on('error', () => {});
    dead.write('GET /ws HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n');
    await new Promise((res) => dead.once('data', res)); const hello = Buffer.from(JSON.stringify({ t: 'hello', role: 'remote', room: tv.code, id: 'deadphone1' }));
    dead.write(Buffer.concat([Buffer.from([0x81, 0x80 | hello.length, 0, 0, 0, 0]), hello])); dead.pause();
    check('S9 (a second phone joins and then freezes)', await until(() => tv.last('peers').n === 2) !== null);
    const big = 'x'.repeat(1900); for (let i = 0; i < 80; i++) { for (let j = 0; j < 100; j++) tv.send(`{"t":"s","st":"ride","fill":"${big}"}`); await wait(8); }
    tv.send({ t: 'e', k: 'after-flood' }); const f = await until(() => a.got.some((m) => m.k === 'after-flood'), 4000);
    check('S9 a frozen phone does not hold up the other one', f !== null && f < 1000 && a.link.state === 'on', f === null ? 'never arrived' : `${f} ms`);
    check('S9 and it is let go', await until(() => tv.last('peers').n === 1, 9000) !== null); dead.destroy(); a.got.length = 0;

    // ---- TV app closed and opened again
    proc.kill('SIGKILL'); check('S2 TV app closed: the phone notices', await until(() => a.link.state === 'lost', 2500) !== null); await wait(1200);
    proc = start(); await up(); check('S2 TV app opening: the phone waits, it does not ask for the code', await until(() => a.link.state === 'wait', 3000) !== null);
    tv = await tvPage(port, tv.code); check('S2 TV app open again: the phone is back by itself with the same code', await until(() => a.link.state === 'on', 3000) !== null && tv.code === a.link.code);
    a.stop(); check('T4 TV is told when the phone app is closed', await until(() => tv.last('peers') && tv.last('peers').n === 0) !== null);

    const b = phone(port + 1, 'phoneB0001'); all.push(b); b.link.join([tv.code]); await until(() => b.link.state === 'on');
    const keep = T.away; T.away = 300; b.away = true; const left = await until(() => tv.last('peers').n === 0 && b.link.state === 'lost', 9500), knocks = b.knocks; await wait(1500);
    check('S13 phone put away: it stops talking to the TV and stops searching, to save its battery', left !== null && b.knocks === knocks, `${b.knocks - knocks} attempts in 1.5 s`);
    T.away = keep; b.away = false; b.link.check(); const k = await until(() => b.link.state === 'on'); check('S13 picked up again: back in a blink', k !== null && k < 1000, `${k} ms`);
    const tv2 = await tvPage(port, tv.code); check('T4 the game opened on another screen: the first one is told, the phone stays', await until(() => tv.find('replaced') && tv.closed) !== null && await until(() => tv2.last('peers') && tv2.last('peers').n === 1) !== null && b.link.state === 'on');
    const old = tv2.code; tv2.send({ t: 'newcode' }); check('T3 "new code" on the TV: phones need the new one', await until(() => b.link.state === 'code') !== null && await until(() => tv2.last('welcome').room !== old) !== null && b.link.renewed);
    b.link.join([tv2.last('welcome').room]); check('T3 and it works', await until(() => b.link.state === 'on') !== null); tv2.ws.close();
  } finally { all.forEach((x) => x.stop()); wifi.close(); proc.kill('SIGKILL'); }
}

async function finding(out, startNode, startJava) {            // the phone app's own TV finder, on this computer's network
  const check = (name, ok, info) => { console.log(`${ok ? 'PASS' : 'FAIL'}: [finding the TV] ${name}  (${info})`); if (!ok) fails++; };
  const look = (...a) => { const r = spawnSync('java', ['-cp', out, 'com.bikeride.tv.Discovery', ...a], { encoding: 'utf8', timeout: 30000 }); const m = (r.stdout || '').match(/^(\d+) (\d+) (.*)$/m) || [0, '0', '0', r.stderr]; return { n: +m[1], ms: +m[2], text: m[3] }; };
  if (!require('../lib/discovery.js').lanIPv4()) { console.log('SKIP: S1 finding the TV (this computer has no network)'); return; }
  for (const [who, start] of [['Fire TV app', startJava], ['game on a computer', startNode]]) {
    const proc = start(); await wait(1200);
    try {
      let r = look('look'); check(`S1 ${who}: found by asking`, r.n === 1 && r.ms < 1500, `${r.ms} ms, ${r.text}`);
      r = look('look', '127.0.0.1:8080'); check(`S1 ${who}: the one used last time is found first`, r.n === 1 && /127\.0\.0\.1/.test(r.text), `${r.ms} ms`);
      r = look('look', '127.0.0.1:9'); check(`S2 ${who}: found again after getting a new address`, r.n === 1 && r.ms < 2500, `${r.ms} ms, ${r.text}`);
      r = look('sweep', '127.0.0.', '8080'); check(`S1 ${who}: found even if the router blocks asking`, r.n > 0 && r.ms < 5000, `${r.ms} ms`);
    } finally { proc.kill('SIGKILL'); await wait(300); }
  }
  {                                                             // a TV with cable and Wi-Fi answers from two addresses; next door there is another TV
    const s = require('dgram').createSocket({ type: 'udp4', reuseAddr: true }); await new Promise((r) => s.bind(8772, r));
    s.on('message', (m, who) => { for (const [from, says] of [['127.0.0.1', '10.9.9.9'], ['127.0.0.2', '10.9.9.9'], ['127.0.0.3', '10.9.9.8']]) { const o = require('dgram').createSocket('udp4'); o.on('error', () => {}); o.bind(0, from, () => o.send(`BIKERIDE 1 ${says} 8080 ${says === '10.9.9.9' ? 'Living room' : 'Bedroom'}`, who.port, '127.0.0.1', () => o.close())); } });
    const c = spawn('java', ['-cp', out, 'com.bikeride.tv.Discovery', 'everyone']); let said = ''; c.stdout.on('data', (d) => (said += d)); await until(() => /^\d+ /m.test(said), 12000); s.close();
    check('S1 one TV with two addresses is offered once, two TVs are offered as two', (said.match(/Living room/g) || []).length === 1 && (said.match(/Bedroom/g) || []).length === 1, said.trim());
  }
  const p = spawn('java', ['-cp', out, 'com.bikeride.tv.Discovery', 'wait'], { stdio: ['ignore', 'pipe', 'ignore'] }); let said = ''; p.stdout.on('data', (d) => (said += d));
  await wait(2500); const early = said, proc = startJava(), t = await until(() => /^1 /m.test(said), 9000); proc.kill('SIGKILL'); p.kill('SIGKILL');
  check('S1 phone looking first, TV opened later: found', early === '' && t !== null, `${t} ms after the TV app was opened`);
}

(async () => {
  const bad = [];
  for (const f of fs.readdirSync(path.join(ROOT, 'public'))) if (/\.(html|js|css)$/.test(f)) { const m = fs.readFileSync(path.join(ROOT, 'public', f), 'utf8').match(/(src|href)="https?:|url\(['"]?https?:|import .*https?:|fetch\(['"]https?:/); if (m) bad.push(f); }
  console.log((bad.length ? 'FAIL: ' : 'PASS: ') + 'T6 nothing is loaded from the internet ' + bad); if (bad.length) fails++;
  const node = (port, host) => () => spawn(process.execPath, ['server.js'], { cwd: ROOT, env: { ...process.env, PORT: String(port), HOST: host || '127.0.0.1' }, stdio: 'ignore' });
  await suite('Node server', 8123, node(8123));
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'bikeride-')), src = path.join(ROOT, 'android/app/src/main/java/com/bikeride/tv');
  const jc = spawnSync('javac', ['-d', out, path.join(src, 'MiniServer.java'), path.join(src, 'Discovery.java')], { encoding: 'utf8' });
  if (jc.error) { console.log(`${process.env.CI ? 'FAIL' : 'SKIP'}: T7 Fire TV app server and TV finder (install a JDK to test them here)`); if (process.env.CI) fails++; }
  else if (jc.status !== 0) { console.log('FAIL: T7 Fire TV app server does not compile\n' + jc.stderr); fails++; }
  else {
    const java = (port) => () => spawn('java', ['-cp', out, 'com.bikeride.tv.MiniServer', String(port), 'public'], { cwd: ROOT, stdio: 'ignore' });
    await suite('Fire TV app server', 8133, java(8133));
    await finding(out, node(8080, '0.0.0.0'), java(8080));
  }
  fs.rmSync(out, { recursive: true, force: true });
  console.log(fails ? `\n${fails} FAILED` : '\nALL LINK CHECKS PASSED'); process.exit(fails ? 1 : 0);
})();
