'use strict';
// Installs both real apps on an Android device or emulator and uses them like a person would: real taps, real
// tilt sensor, real network. The TV app runs on a second (simulated) screen, the phone app on the main one.
//   node test/device.js        both apps (Android 10 or newer; needs adb, one running emulator, both debug APKs built)
//   node test/device.js tv     only the TV app, for older Android like older Fire TVs. The phone's real link code runs on this computer
// Test names start with the requirement they prove (requirements.md).
const { execFileSync, spawnSync } = require('child_process');
const fs = require('fs'), http = require('http');
const APK = 'android/app/build/outputs/apk', TV = 'com.bikeride.tv', PHONE = 'com.bikeride.remote', ACT = 'com.bikeride.tv.MainActivity';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
// APPS = a folder with the two downloaded or published apps; otherwise the ones just built here with Gradle
const apk = (which) => (process.env.APPS ? `${process.env.APPS}/${which === 'tv' ? 'bike-ride-tv' : 'br-remote'}.apk` : `${APK}/${which}/debug/app-${which}-debug.apk`);
const adb = (...a) => { const r = spawnSync('adb', a, { encoding: 'utf8', timeout: 120000, maxBuffer: 1 << 26 }); return ((r.stdout || '') + (r.stderr || '')).trim(); };
const sh = (...a) => adb('shell', ...a);
let fails = 0;
const check = (name, ok, info) => { console.log(`${ok ? 'PASS' : 'FAIL'}: ${name}${info !== undefined ? `  (${info})` : ''}`); if (!ok) fails++; return ok; };

function shot(name) {                                         // a small picture in the log, so it can be looked at without downloading anything
  try {
    const png = `/tmp/${name}.png`; fs.writeFileSync(png, spawnSync('adb', ['exec-out', 'screencap', '-p'], { maxBuffer: 1 << 27 }).stdout);
    const b64 = execFileSync('python3', ['-c', 'import base64,io,sys\nfrom PIL import Image\nim=Image.open(sys.argv[1]).convert("RGB"); im.thumbnail((960,960)); b=io.BytesIO(); im.save(b,"JPEG",quality=55); sys.stdout.write(base64.b64encode(b.getvalue()).decode())', png], { encoding: 'utf8', maxBuffer: 1 << 26 });
    for (let i = 0, n = 0; i < b64.length; i += 4000, n++) console.log(`IMG ${name} ${n} ${b64.slice(i, i + 4000)}`);
  } catch (e) { console.log('no picture', name, e.message.slice(0, 200)); }
}

const getJson = (port, path) => new Promise((res, rej) => { const q = http.get({ host: '127.0.0.1', port, path, headers: { Host: 'localhost' } }, (r) => { let b = ''; r.on('data', (d) => (b += d)); r.on('end', () => { try { res(JSON.parse(b)); } catch (e) { rej(e); } }); }); q.on('error', rej); q.setTimeout(4000, () => q.destroy(new Error('timeout'))); });
class App {                                                   // looks inside the web page of a running app
  constructor(pkg, port) { this.pkg = pkg; this.port = port; }
  async open() {
    const pid = sh('pidof', this.pkg).split(/\s+/)[0]; if (!/^\d+$/.test(pid)) throw new Error('not running');
    adb('forward', `tcp:${this.port}`, `localabstract:webview_devtools_remote_${pid}`);
    const t = (await getJson(this.port, '/json')).find((x) => x.type === 'page' && /^http/.test(x.url)); if (!t) throw new Error('no page yet');
    const ws = new WebSocket(t.webSocketDebuggerUrl.replace(/^ws:\/\/[^/]*/, `ws://127.0.0.1:${this.port}`)); await new Promise((r, j) => { ws.onopen = r; ws.onerror = () => j(new Error('refused')); });
    let id = 0; const open = {}; ws.onmessage = (e) => { const m = JSON.parse(e.data); if (open[m.id]) { open[m.id](m); delete open[m.id]; } };
    this.ask = (expression) => new Promise((res, rej) => { const i = ++id; open[i] = (m) => (m.result && !m.result.exceptionDetails ? res(m.result.result.value) : rej(new Error(JSON.stringify(m.result || m.error).slice(0, 300)))); ws.send(JSON.stringify({ id: i, method: 'Runtime.evaluate', params: { expression, returnByValue: true } })); setTimeout(() => rej(new Error('no answer')), 8000); });
    this.close = () => { try { ws.close(); } catch { /* gone */ } }; return this;
  }
  async ev(js) { try { return await this.ask(js); } catch (e) { return undefined; } }
  // Seconds until something is true (reconnecting to the page if the app was restarted), or null
  async until(js, ms) { const t = Date.now(); while (Date.now() - t < ms) { try { if (!this.ask) await this.open(); if (await this.ask(js)) return (Date.now() - t) / 1000; } catch (e) { if (this.close) this.close(); this.ask = null; } await wait(100); } return null; }
  forget() { if (this.close) this.close(); this.ask = null; }
  // Is it really there on the glass, not only in the page? Compares the colour of the screen just inside the element's corner
  async seen(sel, colour, ms) {
    const t = Date.now(); let got = '';
    while (Date.now() - t < ms) {
      const p = await this.ev(`(()=>{const r=document.querySelector('${sel}').getBoundingClientRect();return r.width?[(r.left+8)*devicePixelRatio,(r.top+8)*devicePixelRatio]:null})()`);
      if (p) { fs.writeFileSync('/tmp/seen.png', spawnSync('adb', ['exec-out', 'screencap', '-p'], { maxBuffer: 1 << 27 }).stdout); got = spawnSync('python3', ['-c', 'import sys\nfrom PIL import Image\nprint("%02x%02x%02x" % Image.open("/tmp/seen.png").convert("RGB").getpixel((int(float(sys.argv[1])),int(float(sys.argv[2])))))', String(p[0]), String(p[1])], { encoding: 'utf8' }).stdout.trim(); }
      const near = got && [0, 2, 4].every((i) => Math.abs(parseInt(got.slice(i, i + 2), 16) - parseInt(colour.slice(i, i + 2), 16)) < 45); if (near) return (Date.now() - t) / 1000; await wait(200);
    }
    console.log(`expected #${colour} at ${sel}, saw #${got}`); return null;
  }
  async tap(sel) {                                            // a real finger on the real screen
    const p = await this.ev(`(()=>{const e=document.querySelector('${sel}');if(!e)return null;const r=e.getBoundingClientRect();return r.width?[(r.left+r.width/2)*devicePixelRatio,(r.top+r.height/2)*devicePixelRatio]:null})()`);
    if (!p) { console.log('nothing to tap:', sel); return false; } sh('input', 'tap', String(Math.round(p[0])), String(Math.round(p[1]))); return true;
  }
}
const tv = new App(TV, 9301), ph = new App(PHONE, 9302);
// Does the app keep the screen on? Looking into a page (developer tools) does that by itself, so look away first
async function awake(app) {
  app.forget(); await wait(1800);
  const on = sh('dumpsys', 'window', 'windows').split(/Window #\d+/).some((w) => w.includes(`${app.pkg}/`) && /KEEP_SCREEN_ON/.test(w));
  await app.until('true', 8000); return on;
}
// The colours the game really drew, read back from its own 3D picture: a world has many, a black screen has one
const COLOURS = `(() => { const s = __br.stage, gl = s.renderer.getContext(), p = new Uint8Array(4), seen = {}; s.renderer.render(s.scene, s.cam);
  for (let i = 1; i < 12; i++) for (let j = 1; j < 8; j++) { gl.readPixels(gl.drawingBufferWidth * i / 12, gl.drawingBufferHeight * j / 8, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, p); seen[p[0] >> 4 << 8 | p[1] >> 4 << 4 | p[2] >> 4] = 1; } return Object.keys(seen).length; })()`;
async function drawnWorld() {
  let n; try { n = await tv.ask(COLOURS); } catch (e) { n = e.message; }
  check('G1 the 3D world is really drawn', n >= 8, `${n} different colours; ${(await tv.ev('navigator.userAgent') || '').replace(/.*(Chrome\/[\d.]+).*/, '$1')}`);
}
const hold = (turn, flipped) => { const a = (turn * Math.PI) / 180, s = flipped ? -9.81 : 9.81; adb('emu', 'sensor', 'set', 'acceleration', `${(s * Math.cos(a)).toFixed(2)}:${(s * Math.sin(a)).toFixed(2)}:0`); };
// Android itself shows "Viewing full screen" the first time an app fills the screen. Tap "Got it", like anyone would.
async function gotIt() {
  for (let i = 0; i < 4; i++) {
    if (!/ImmersiveModeConfirmation/.test(sh('dumpsys', 'window', 'windows'))) return;
    sh('uiautomator', 'dump', '/sdcard/ui.xml'); const b = sh('cat', '/sdcard/ui.xml').match(/text="Got it"[^>]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/i);
    if (b) sh('input', 'tap', String((+b[1] + +b[3]) / 2), String((+b[2] + +b[4]) / 2)); else { const s = sh('wm', 'size').match(/(\d+)x(\d+)/), w = Math.max(+s[1], +s[2]), h = Math.min(+s[1], +s[2]); sh('input', 'tap', String(Math.round(w * 0.7354)), String(Math.round(h * 0.4839))); }
    await wait(1200);
  }
}
const sec = (t) => (t === null ? 'never' : t.toFixed(1) + ' s');
// "Google Play services has stopped" and the like: a virtual device's own troubles would lie on top of the game and take every key.
// A crash of our own apps is not hidden by this, healthy() finds it in the crash log.
const tidy = () => { sh('settings', 'put', 'global', 'hide_error_dialogs', '1'); sh('am', 'broadcast', '-a', 'android.intent.action.CLOSE_SYSTEM_DIALOGS'); };
const onTop = () => (sh('dumpsys', 'window', 'windows').match(/mCurrentFocus=[^\n]*/) || sh('dumpsys', 'window').match(/mCurrentFocus=[^\n]*/) || ['?'])[0].slice(0, 120);

const about = () => console.log('android', sh('getprop', 'ro.build.version.sdk'), '| webview', (sh('dumpsys', 'webviewupdate').match(/Current WebView package[^\n]*?, ([\d.]+)\)/) || sh('dumpsys', 'package', 'com.google.android.webview').match(/versionName=(\S+)/) || [])[1]);
const done = () => { console.log(fails ? `\n${fails} FAILED` : '\nALL DEVICE CHECKS PASSED'); process.exit(process.env.REPORT_ONLY ? 0 : fails ? 1 : 0); };
const OUR_CRASH = (l) => /(Process: |>>> )(com\.bikeride\.|[\w.]*\.webview|com\.android\.chrome)/.test(l);
function healthy() {
  // Whose crash was it? Java writes "Process: name", native code ">>> name <<<". The game page runs in a process of the web engine, so that counts too.
  // Others do not: Android's own uiautomator, which this test uses to read the screen, sometimes crashes when it is done.
  const log = adb('logcat', '-b', 'crash', '-d').split('\n'), ours = log.filter(OUR_CRASH), all = log.filter((l) => /FATAL EXCEPTION|Fatal signal|>>> /.test(l));
  check('S12 no app crashed', ours.length === 0, ours.slice(0, 6).join(' / ') || 'no crashes'); if (all.length) console.log('every crash on this device:', all.slice(0, 6).join(' / '));
  const errs = adb('logcat', '-d', '-s', 'chromium:*').split('\n').filter((l) => /Uncaught|SyntaxError|TypeError/.test(l)); check('S12 no errors on any page', errs.length === 0, errs.slice(0, 4).join(' / ') || 'none');
}

async function tvOnly() {
  const { Worker } = require('worker_threads'), port = 18080; about();
  adb('uninstall', TV); check('S12 the TV app installs', /Success/.test(adb('install', '-r', '-g', apk('tv')))); sh('input', 'keyevent', '82'); tidy(); sh('logcat', '-c');
  // the tile, where a TV lists its apps (a phone has no such list and stays on its home screen)
  sh('input', 'keyevent', 'HOME'); await wait(4000); sh('am', 'start', '-a', 'android.intent.action.ALL_APPS'); await wait(4000); shot('tv-0-apps'); sh('input', 'keyevent', 'HOME'); await wait(1500);
  const tile = sh('monkey', '-p', TV, '-c', 'android.intent.category.LEANBACK_LAUNCHER', '1'); check('S12 the TV app can be opened from the home screen of a TV', /Events injected: 1/.test(tile), tile.split('\n').pop());
  adb('forward', `tcp:${port}`, 'tcp:8080');
  const get = (p) => new Promise((r) => { const q = http.get({ host: '127.0.0.1', port, path: p }, (a) => { let b = ''; a.on('data', (d) => (b += d)); a.on('end', () => r(b)); }); q.on('error', () => r('')); q.setTimeout(3000, () => q.destroy()); });
  let up = ''; for (let i = 0; i < 90 && !up; i++) { up = await get('/tv'); await wait(500); } check('S12 the game server inside the TV app is running', up.startsWith('BIKERIDE 1'), up);
  check('S12 the TV listens for phones and keeps the Wi-Fi awake', /bikeride:find/.test(sh('dumpsys', 'wifi')) || /bikeride/.test(sh('dumpsys', 'wifi')));
  const ready = await tv.until('window.__tooOld === true || !!(window.__br && __br.track && __br.code)', 120000); await wait(2500); await gotIt(); shot('tv-1-menu');
  if (await tv.ev('window.__tooOld')) { check('T8 an outdated web engine is explained instead of showing a black screen', /newer web engine/.test(await tv.ev('document.body.innerText'))); healthy(); done(); }
  check('S12 the TV app starts and shows a code', ready !== null, sec(ready));
const phone = new Worker(`const { parentPort } = require('worker_threads'), { PhoneLink } = require(${JSON.stringify(require('path').resolve('public/link.js'))}); let x = 0, talk = true;
    const link = new PhoneLink({ base: 'http://127.0.0.1:${port}', id: 'devicetest1', change() {}, message() {} }); setInterval(() => { if (talk) link.steer(x, 0); }, 20);
    parentPort.on('message', (m) => { if (m.code) link.join([m.code]); if (m.press) link.press(...m.press); if ('x' in m) x = m.x; if ('talk' in m) talk = m.talk; });`, { eval: true });
  phone.postMessage({ code: await tv.ev('__br.code') });
  check('S12 a phone pairs with the code', (await tv.until('__br.cockpit.phones.length === 1', 8000)) !== null);
  phone.postMessage({ press: ['track', 2] }); check('S7 choosing a track on the phone changes the TV', (await tv.until("__br.track.id === 'desert'", 60000)) !== null);
  phone.postMessage({ press: ['start'] }); const go = await tv.until("!!__br.ride && __br.ride.status === 'ride' && __br.ride.v > 8", 90000); check('S7 START on the phone starts the ride', go !== null, sec(go));
  await drawnWorld();
  await tv.ev('__br.ride.items.forEach((i) => { i.gone = true; })');
  phone.postMessage({ x: 0.7 }); let t = await tv.until('__br.ride.steer > 0.6 && __br.ride.lean > 0.2', 15000); check('S12 steering right: the bike leans right', t !== null, sec(t)); shot('tv-2-riding');
  phone.postMessage({ x: -0.7 }); t = await tv.until('__br.ride.steer < -0.6 && __br.ride.lean < -0.2', 15000); check('S12 steering left: the bike leans left', t !== null, sec(t)); phone.postMessage({ x: 0 }); await wait(800);
  phone.postMessage({ talk: false }); t = await tv.until("__br.mode === 'paused' && __br.pausedBy === 'link'", 8000); check('S5 phone goes silent: the ride pauses', t !== null, sec(t)); await wait(800); shot('tv-3-waiting');
  phone.postMessage({ talk: true }); t = await tv.until("__br.mode === 'ride'", 8000); check('S6 phone is back: the ride carries on by itself', t !== null, sec(t)); await wait(2500);
  await tv.ev("window.__keys = []; addEventListener('keydown', (e) => __keys.push(e.key + ' ' + e.keyCode))");
  tidy(); await wait(500); const top = onTop();
  sh('input', 'keyevent', 'KEYCODE_DPAD_DOWN'); await wait(700);   // on a device with a touchscreen the first press only leaves touch mode
  sh('input', 'keyevent', 'KEYCODE_DPAD_CENTER'); t = await tv.until("__br.mode === 'paused'", 6000); sh('input', 'keyevent', 'BACK'); const l = await tv.until("__br.mode === 'lobby'", 6000); check('S12 TV remote: OK pauses, Back returns to the menu', t !== null && l !== null, `OK ${sec(t)}, Back ${sec(l)}, keys seen by the page: ${await tv.ev('__keys.join()')}; ${top}`);
  const f0 = await tv.ev('__br.stage.renderer.info.render.frame'), at = Date.now(); await wait(3000);
  console.log('pictures per second on this virtual device:', (((await tv.ev('__br.stage.renderer.info.render.frame')) - f0) / (Date.now() - at) * 1000).toFixed(1), '| WebGL2:', await tv.ev('__br.stage.renderer.capabilities.isWebGL2'));
  healthy(); done();
}

(async () => {
  if (process.argv[2] === 'tv') { await tvOnly(); return; }
  about();
  for (const [n, f] of [['tv', 'tv'], ['phone', 'remote']]) { adb('uninstall', f === 'tv' ? TV : PHONE); check(`S12 the ${n} app installs`, /Success/.test(adb('install', '-r', '-g', apk(f)))); }
  for (const k of ['window_animation_scale', 'transition_animation_scale', 'animator_duration_scale']) sh('settings', 'put', 'global', k, '0');
  sh('input', 'keyevent', '82'); sh('settings', 'put', 'global', 'overlay_display_devices', '640x360/160'); await wait(3000);
  const tvScreen = [...sh('dumpsys', 'display').matchAll(/mDisplayId=(\d+)/g)].map((m) => m[1]).find((i) => i !== '0') || '0';
  const startTv = () => sh('am', 'start', '--display', tvScreen, '-n', `${TV}/${ACT}`), startPhone = () => sh('am', 'start', '--display', '0', '-n', `${PHONE}/${ACT}`);
  tidy(); sh('logcat', '-c'); hold(0);

  // ---- first time ever: phone app opened before the TV app
  startPhone(); await wait(7000); shot('1-phone-looking-for-tv');
  startTv(); const tvUp = await tv.until('!!(window.__br && __br.track && __br.code)', 90000); check('S12 the TV app starts and shows a code', tvUp !== null, sec(tvUp));
  const found = await ph.until("!!window.__brRemote && !document.getElementById('code-screen').hidden", 40000);
  check('S1 the phone finds the TV by itself, although it was opened first', found !== null, sec(found) + ' after the TV was ready'); shot('2-phone-enter-code');
  await gotIt();
  const code = await tv.ev('__br.code'); for (const c of code || '') { await ph.tap(`#pad [data-c="${c}"]`); await wait(150); }
  const paired = await ph.until("!document.getElementById('menu-screen').hidden && __brRemote.link.state === 'on'", 15000);
  check('S12 entering the code pairs them', paired !== null && (await tv.ev('__br.cockpit.phones.length')) === 1, sec(paired)); await wait(1500); shot('3-phone-menu');
  const locks = sh('dumpsys', 'wifi'); check('S12 both apps keep the Wi-Fi awake, and the TV listens for phones', (locks.match(/bikeride:link/g) || []).length >= 2 && /bikeride:find|Multicast.*bikeride/s.test(locks), `${(locks.match(/WifiLock\{bikeride[^}]*\}/g) || []).slice(0, 2).join(' ')}`);

  await ph.tap('#tracks .card[data-i="2"]'); const same = await tv.until("__br.track.id === 'desert'", 40000); check('S7 choosing a track on the phone changes the TV', same !== null && (await ph.ev('__brRemote.state.tr')) === 2, sec(same));
  await ph.tap('#start-btn'); const go = await tv.until("!!__br.ride && __br.ride.status === 'ride' && __br.ride.v > 4", 60000); check('S7 START on the phone starts the ride on the TV', go !== null && (await ph.ev("!document.getElementById('ride-screen').hidden")) === true, sec(go));

  // ---- steering with the real sensor, held both ways round
  const clear = () => tv.ev('__br.ride.items.forEach((i) => { i.gone = true; }), __br.ride.s = Math.min(__br.ride.s, 400)');
  for (const flipped of [false, true]) {
    if (flipped) { hold(0, true); await wait(6000); }
    for (const [side, deg, js] of [['right', 25, '> 0.35'], ['left', -25, '< -0.35']]) {
      await clear(); hold(deg, flipped); const t = await tv.until(`__br.ride.steer ${js}`, 20000);
      check(`S12 turning the phone ${side} steers ${side}${flipped ? ', held the other way round' : ''}`, t !== null, `steer ${(await tv.ev('__br.ride.steer.toFixed(2)'))}, phone rotation ${await ph.ev('screen.orientation.angle')}`);
      if (side === 'right') shot(flipped ? '5-riding-flipped' : '4-riding');
    }
    hold(0, flipped); await wait(4000);
  }

  const motor = sh('dumpsys', 'vibrator') + sh('dumpsys', 'vibrator_manager'); check('H9 the phone app makes the phone vibrate', /com\.bikeride\.remote/.test(motor));
  check('H9 phone and TV cannot fall asleep during a ride', (await awake(ph)) && (await awake(tv)));
  await drawnWorld();

  // ---- things that happen in real life
  await clear(); sh('input', 'keyevent', 'BACK'); let t = await tv.until("__br.mode === 'paused'", 6000); check('S7 Back on the phone pauses instead of quitting', t !== null && /^\d+$/.test(sh('pidof', PHONE)), sec(t));
  await ph.until("!document.getElementById('pause-panel').hidden", 4000); await ph.tap('#resume-btn'); t = await tv.until("__br.mode === 'ride'", 6000); check('S7 RESUME carries on', t !== null, sec(t)); await wait(2500);
  sh('input', 'keyevent', 'HOME'); t = await tv.until("__br.mode === 'paused'", 6000); check('S7 leaving the phone app pauses the ride', t !== null && (await tv.ev('__br.pausedBy')) === 'phone', `${sec(t)}, paused by: ${await tv.ev('__br.pausedBy')}`); await wait(1500);
  startPhone(); t = await ph.until("__brRemote.link.state === 'on' && !document.getElementById('pause-panel').hidden", 15000); const see = await ph.seen('#resume-btn', 'ffd02e', 12000); check('S7 coming back shows the paused ride, on the page and on the glass', t !== null && see !== null, `${sec(t)}, ${sec(see)}`); shot('6-phone-paused');
  await ph.tap('#resume-btn'); t = await tv.until("__br.mode === 'ride'", 6000); check('S7 and RESUME works after coming back', t !== null && (await ph.seen('.pad.left', '8d1c17', 8000)) !== null, sec(t)); await wait(2500);

  sh('am', 'force-stop', PHONE); ph.forget(); await wait(1500); startPhone();
  t = await ph.until("!!window.__brRemote && __brRemote.link.state === 'on' && !!__brRemote.state", 30000); check('S2 phone app closed and opened again: connects by itself, no code', t !== null, sec(t));
  sh('am', 'force-stop', PHONE); ph.forget(); const saved = '/data/data/com.bikeride.remote/shared_prefs/bikeride.xml'; sh('run-as', PHONE, 'sed', '-i', 's/[0-9.]*:8080/10.0.2.99:8080/', saved);
  const moved = /10\.0\.2\.99:8080/.test(sh('run-as', PHONE, 'cat', saved)); startPhone(); t = await ph.until("!!window.__brRemote && __brRemote.link.state === 'on' && !!__brRemote.state", 30000);
  check('S2 the TV got a new address: found again, no code', moved && t !== null, sec(t));
  sh('am', 'force-stop', TV); tv.forget(); t = await ph.until("!document.getElementById('cover').hidden", 8000); check('S7 the phone says so when the TV app is closed', t !== null, `${sec(t)}: ${await ph.ev("document.getElementById('cover-title').textContent")}`); await wait(4000); shot('7-phone-tv-closed');
  startTv(); await tv.until('!!(window.__br && __br.track && __br.code)', 90000); t = await ph.until("__brRemote.link.state === 'on' && !document.getElementById('menu-screen').hidden", 30000);
  check('S2 TV app closed and opened again: the phone connects by itself, same code', t !== null && (await tv.ev('__br.code')) === code, sec(t));

  await ph.ev('Android.awake(false)'); const off = !(await awake(ph)); await ph.ev('Android.awake(true)'); const on = await awake(ph);
  check('S13 the screen may sleep when nobody plays, and stays on again when someone does', off && on, `may sleep: ${off}, stays on: ${on}`);

  // ---- choosing another TV, and changing your mind
  await ph.until("!document.getElementById('menu-screen').hidden", 5000); await ph.tap('#tv-btn'); await wait(3500); shot('8-choose-tv');
  sh('uiautomator', 'dump', '/sdcard/ui.xml'); const list = (sh('cat', '/sdcard/ui.xml').match(/text="[^"]*\(\d+\.\d+\.\d+\.\d+:\d+\)"/g) || []); check('S1 "Choose another TV" lists this TV, once', list.length === 1, list.join(' '));
  sh('input', 'keyevent', 'BACK'); await wait(1200); check('S1 Back returns to the TV that is still connected', (await ph.seen('#start-btn', 'ffd02e', 6000)) !== null && (await ph.ev('__brRemote.link.state')) === 'on');

  // ---- the TV remote on the real TV app
  const before = await tv.ev('__br.track.index'); sh('input', '-d', tvScreen, 'keyevent', 'KEYCODE_DPAD_RIGHT'); t = await tv.until(`__br.track.index !== ${before}`, 30000);
  sh('input', '-d', tvScreen, 'keyevent', 'KEYCODE_DPAD_CENTER'); const ok = await tv.until("__br.mode === 'ride'", 30000); check('S12 the TV remote chooses a track and starts a ride', t !== null && ok !== null, `${sec(t)}, ${sec(ok)}`);

  // ---- the TV app on a full screen, to look at
  sh('am', 'force-stop', PHONE); sh('am', 'force-stop', TV); sh('settings', 'put', 'global', 'overlay_display_devices', 'null'); await wait(2500); tv.forget();
  sh('am', 'start', '-n', `${TV}/${ACT}`); await tv.until('!!(window.__br && __br.track && __br.code)', 90000); await wait(3000); shot('9-tv-menu');
  sh('input', 'keyevent', 'KEYCODE_DPAD_CENTER'); await tv.until("!!__br.ride && __br.ride.status === 'ride' && __br.ride.v > 20", 60000); shot('10-tv-riding');

  // ---- name and icon, the way Android shows them
  for (const [n, pkg] of [['11-phone-app-info', PHONE], ['12-tv-app-info', TV]]) { sh('am', 'start', '-a', 'android.settings.APPLICATION_DETAILS_SETTINGS', '-d', `package:${pkg}`); await wait(3500); shot(n); sh('input', 'keyevent', 'BACK'); }

  healthy(); done();
})().catch((e) => { console.log('FAIL: S12 the test itself stopped:', e.stack); process.exit(process.env.REPORT_ONLY ? 0 : 1); });
