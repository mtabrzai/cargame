'use strict';
// Phone <-> TV link, over real WebSockets. Run against the Node server, and against the server inside
// the Fire TV app when Java is installed (it is plain Java, so it runs on a computer too).
const { spawn, spawnSync } = require('child_process');
const fs = require('fs'), http = require('http'), os = require('os'), path = require('path');
const ROOT = path.join(__dirname, '..');
if (typeof WebSocket === 'undefined') { console.error('FAIL: this test needs Node >= 22 (global WebSocket).'); process.exit(1); }
let fails = 0;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms) => { const t = Date.now(); while (Date.now() - t < (ms || 3000)) { if (fn()) return true; await wait(20); } return false; };
const get = (url) => new Promise((res, rej) => http.get(url, (r) => { let b = ''; r.on('data', (d) => (b += d)); r.on('end', () => res({ status: r.statusCode, body: b, type: r.headers['content-type'] })); }).on('error', rej));
class Client {
  constructor(port) { this.got = []; this.closed = false; this.ws = new WebSocket(`ws://127.0.0.1:${port}/ws`); this.open = new Promise((r) => { this.ws.onopen = r; }); this.ws.onmessage = (e) => this.got.push(JSON.parse(e.data)); this.ws.onclose = () => { this.closed = true; }; }
  send(o) { this.ws.send(typeof o === 'string' ? o : JSON.stringify(o)); }
  find(t, f) { return this.got.find((m) => m.t === t && (!f || f(m))); }
}

async function suite(label, port, cmd, args, env) {
  const check = (name, ok) => { console.log(`${ok ? 'PASS' : 'FAIL'}: [${label}] ${name}`); if (!ok) fails++; };
  const proc = spawn(cmd, args, { cwd: ROOT, env: { ...process.env, ...env }, stdio: 'ignore' });
  const base = `http://127.0.0.1:${port}`;
  try {
    let up = false; for (let i = 0; i < 80 && !up; i++) { try { up = (await get(`${base}/healthz`)).body === 'ok'; } catch { await wait(100); } }
    check('T7 server starts', up); if (!up) return;
    const pages = await Promise.all(['/', '/remote', '/remote?room=ABCD', '/vendor/three.min.js', '/img/coast.jpg', '/../server.js', '/nope'].map((p) => get(base + p)));
    check('T7 serves the TV page, phone page, 3D library and pictures', pages.slice(0, 5).every((p) => p.status === 200) && pages[4].type === 'image/jpeg');
    check('T7 does not serve anything else', pages[5].status >= 400 && pages[6].status === 404);

    const tv = new Client(port); await tv.open; tv.send({ t: 'hello', role: 'display', room: '' });
    check('T3 TV gets a 4-letter code', await until(() => tv.find('welcome')) && /^[A-Z2-9]{4}$/.test(tv.find('welcome').room));
    const code = tv.find('welcome').room;
    const lost = new Client(port); await lost.open; lost.send({ t: 'hello', role: 'remote', room: code === 'ZZZZ' ? 'YYYY' : 'ZZZZ' });
    check('T3 wrong code gives a clear message', await until(() => lost.find('err', (m) => /not found/i.test(m.msg))));
    lost.send({ t: 'a', a: 'start' });
    const ph = new Client(port); await ph.open; ph.send({ t: 'hello', role: 'remote', room: code.toLowerCase() });
    check('T3 right code pairs (capitals do not matter)', await until(() => ph.find('welcome')) && await until(() => tv.find('peers', (m) => m.n === 1)));
    ph.send({ t: 'i', x: -0.5, b: 1 }); ph.send({ t: 'a', a: 'start' });
    check('T3 steering, brake and buttons reach the TV', await until(() => tv.find('i', (m) => m.x === -0.5 && m.b === 1)) && await until(() => tv.find('a')));
    check('T3 an unpaired phone cannot control the game', tv.got.filter((m) => m.t === 'a').length === 1);
    tv.send({ t: 's', st: 'ride', sp: 100 }); tv.send({ t: 'e', k: 'crash' });
    check('T3 speed and crash events reach the phone', await until(() => ph.find('s') && ph.find('e')));
    ph.send({ t: 's', st: 'fake' }); ph.send('{broken'); ph.send({ t: 'i', x: 0, pad: 'x'.repeat(4000) }); ph.send({ t: 'i', x: 0.25, b: 0 });
    check('T3 bad messages are ignored', await until(() => tv.find('i', (m) => m.x === 0.25)) && !tv.find('s') && !tv.find('i', (m) => m.pad));
    ph.ws.close();
    check('T4 TV is told when the phone drops out', await until(() => tv.find('peers', (m) => m.n === 0 && tv.got.indexOf(m) > 1)));
    const ph2 = new Client(port); await ph2.open; ph2.send({ t: 'hello', role: 'remote', room: code }); await until(() => ph2.find('welcome'));
    tv.ws.close();
    check('T4 phone is told when the TV drops out', await until(() => ph2.find('tv', (m) => m.on === false)));
    const tv2 = new Client(port); await tv2.open; tv2.send({ t: 'hello', role: 'display', room: code });
    check('T4 TV comes back to the same code with the phone still paired', await until(() => tv2.find('welcome', (m) => m.room === code)) && await until(() => tv2.find('peers', (m) => m.n === 1)));
  } finally { proc.kill(); }
}

(async () => {
  const bad = [];
  for (const f of fs.readdirSync(path.join(ROOT, 'public'))) if (/\.(html|js|css)$/.test(f)) { const m = fs.readFileSync(path.join(ROOT, 'public', f), 'utf8').match(/(src|href)="https?:|url\(['"]?https?:|import .*https?:|fetch\(['"]https?:/); if (m) bad.push(f); }
  console.log((bad.length ? 'FAIL: ' : 'PASS: ') + 'T6 nothing is loaded from the internet ' + bad); if (bad.length) fails++;
  await suite('Node server', 8123, process.execPath, ['server.js'], { PORT: '8123', HOST: '127.0.0.1' });
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'bikeride-')), src = path.join(ROOT, 'android/app/src/main/java/com/bikeride/tv');
  const jc = spawnSync('javac', ['-d', out, path.join(src, 'MiniServer.java'), path.join(src, 'Discovery.java')], { encoding: 'utf8' });
  if (jc.error) { console.log(`${process.env.CI ? 'FAIL' : 'SKIP'}: T7 Fire TV app server (install a JDK to test it here)`); if (process.env.CI) fails++; }
  else if (jc.status !== 0) { console.log('FAIL: T7 Fire TV app server does not compile\n' + jc.stderr); fails++; }
  else await suite('Fire TV app server', 8124, 'java', ['-cp', out, 'com.bikeride.tv.MiniServer', '8124', 'public']);
  fs.rmSync(out, { recursive: true, force: true });
  console.log(fails ? `\n${fails} FAILED` : '\nALL LINK CHECKS PASSED'); process.exit(fails ? 1 : 0);
})();
