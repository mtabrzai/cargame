'use strict';
// Installs both real apps on an Android device or emulator, and drives them like a person would.
// First version: does the set-up work at all?
const { execFileSync, spawnSync } = require('child_process');
const http = require('http');
const APK = 'android/app/build/outputs/apk', TV = 'com.bikeride.tv', PHONE = 'com.bikeride.remote', ACT = 'com.bikeride.tv.MainActivity';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const adb = (...a) => { const r = spawnSync('adb', a, { encoding: 'utf8', timeout: 120000, maxBuffer: 1 << 26 }); return ((r.stdout || '') + (r.stderr || '')).trim(); };
const sh = (...a) => adb('shell', ...a);
const say = (...a) => console.log('[device]', ...a);

function shot(name) {                                         // small picture into the log, so it can be looked at without downloading anything
  const png = `/tmp/${name}.png`; require('fs').writeFileSync(png, spawnSync('adb', ['exec-out', 'screencap', '-p'], { maxBuffer: 1 << 27 }).stdout);
  const b64 = execFileSync('python3', ['-c', `
import base64, io, sys
from PIL import Image
im = Image.open(sys.argv[1]).convert('RGB'); im.thumbnail((900, 900)); b = io.BytesIO(); im.save(b, 'JPEG', quality=55); sys.stdout.write(base64.b64encode(b.getvalue()).decode())`, png], { encoding: 'utf8', maxBuffer: 1 << 26 });
  for (let i = 0, n = 0; i < b64.length; i += 4000, n++) console.log(`IMG ${name} ${n} ${b64.slice(i, i + 4000)}`);
}
const getJson = (port, path) => new Promise((res, rej) => { const q = http.get({ host: '127.0.0.1', port, path, headers: { Host: 'localhost' } }, (r) => { let b = ''; r.on('data', (d) => (b += d)); r.on('end', () => { try { res(JSON.parse(b)); } catch (e) { rej(e); } }); }); q.on('error', rej); q.setTimeout(4000, () => q.destroy(new Error('timeout'))); });
async function page(pkg, port) {                              // talk to the web page inside an app
  const pid = sh('pidof', pkg).split(/\s+/)[0]; if (!pid) throw new Error(pkg + ' is not running');
  adb('forward', `tcp:${port}`, `localabstract:webview_devtools_remote_${pid}`);
  const t = (await getJson(port, '/json')).find((x) => x.type === 'page'); if (!t) throw new Error('no page in ' + pkg);
  const ws = new WebSocket(t.webSocketDebuggerUrl.replace(/^ws:\/\/[^/]*/, `ws://127.0.0.1:${port}`)); await new Promise((r, j) => { ws.onopen = r; ws.onerror = () => j(new Error('devtools refused')); });
  let id = 0; const open = {}; ws.onmessage = (e) => { const m = JSON.parse(e.data); if (open[m.id]) { open[m.id](m); delete open[m.id]; } };
  return { url: t.url, ev: (expression) => new Promise((res, rej) => { const i = ++id; open[i] = (m) => (m.result && !m.result.exceptionDetails ? res(m.result.result.value) : rej(new Error(JSON.stringify(m.result || m.error).slice(0, 400)))); ws.send(JSON.stringify({ id: i, method: 'Runtime.evaluate', params: { expression, returnByValue: true, awaitPromise: true } })); setTimeout(() => rej(new Error('no answer: ' + expression.slice(0, 60))), 15000); }) };
}
const attempt = async (name, f) => { try { say(name, '->', await f()); } catch (e) { say(name, '-> PROBLEM:', e.message); } };

(async () => {
  say('android', sh('getprop', 'ro.build.version.sdk'), '| webview', sh('dumpsys', 'package', 'com.android.webview').match(/versionName=\S+/)?.[0], '| screen', sh('wm', 'size'), sh('wm', 'density'));
  say('install tv', adb('install', '-r', '-g', `${APK}/tv/debug/app-tv-debug.apk`)); say('install phone', adb('install', '-r', '-g', `${APK}/remote/debug/app-remote-debug.apk`));
  for (const k of ['window_animation_scale', 'transition_animation_scale', 'animator_duration_scale']) sh('settings', 'put', 'global', k, '0');
  sh('input', 'keyevent', '82');
  sh('settings', 'put', 'global', 'overlay_display_devices', '640x360/160'); await wait(4000);
  const ids = [...new Set([...sh('dumpsys', 'display').matchAll(/mDisplayId=(\d+)/g)].map((m) => m[1]))]; say('displays', ids.join(','));
  const tvDisplay = ids.find((i) => i !== '0') || '0';
  say('start tv app', sh('am', 'start', '--display', tvDisplay, '-n', `${TV}/${ACT}`)); await wait(25000);
  let tv = null, ph = null;
  await attempt('tv page', async () => { tv = await page(TV, 9301); return tv.url; });
  await attempt('tv state', async () => JSON.stringify(await tv.ev('({code: __br.code, mode: __br.mode, track: __br.track && __br.track.id, dpr: devicePixelRatio, w: innerWidth, h: innerHeight, ua: navigator.userAgent, gl: __br.stage.renderer.capabilities.isWebGL2, ms: __br.stage.ms})')));
  adb('emu', 'sensor', 'set', 'acceleration', '9.77:0:0'); say('sensor', adb('emu', 'sensor', 'get', 'acceleration'));
  say('start phone app', sh('am', 'start', '--display', '0', '-n', `${PHONE}/${ACT}`)); await wait(6000);
  shot('phone-first-screen');
  await attempt('phone page', async () => { ph = await page(PHONE, 9302); return ph.url; });
  say('sensors', sh('dumpsys', 'sensorservice').split('\n').filter((l) => /gravity|accelerometer/i.test(l)).slice(0, 6).join(' | '));
  say('crashes', adb('logcat', '-d', '-s', 'AndroidRuntime:E').split('\n').slice(-12).join('\n'));
  say('page messages', adb('logcat', '-d', '-s', 'chromium:*').split('\n').slice(-15).join('\n'));
  adb('exec-out', 'true'); process.exit(0);
})();
