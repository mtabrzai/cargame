'use strict';
// Phone side: the handlebar. The player looks at the TV, so everything here works without looking.
(() => {
  const $ = (id) => document.getElementById(id), TILT = window.BRTilt, DEFS = window.BRTracks.DEFS;
  const steering = new TILT.Steering(), native = !!(window.Android && window.Android.tiltSupported && window.Android.tiltSupported());
  let ws = null, room = null, st = { st: 'lobby', tr: 0 }, tilt = false, lastTilt = 0, x = 0, arrow = 0, sent = 0, lastX = 9, lastB = null, retry = 0;
  const brakes = new Set();
  const send = (o) => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(o)); };
  const act = (a, n) => send({ t: 'a', a, n });
  const buzz = (p) => { try { if (navigator.vibrate) navigator.vibrate(p); } catch (e) { /* no vibration */ } };

  // ---------- tilt ----------
  const screenAngle = () => (screen.orientation && typeof screen.orientation.angle === 'number' ? screen.orientation.angle : ((window.orientation || 0) + 360) % 360);
  function gravity(ux, uy, uz, angle) { tilt = true; lastTilt = performance.now(); x = steering.push(TILT.rollDeg(ux, uy, uz, angle), lastTilt); }
  window.__brGravity = (ux, uy, uz, angle) => gravity(ux, uy, uz, angle);   // sent by the Android app
  async function askTilt() {
    if (native) return;
    try { const D = window.DeviceOrientationEvent; if (D && D.requestPermission && (await D.requestPermission()) !== 'granted') return; } catch (e) { return; }
    addEventListener('deviceorientation', (e) => { if (e.beta !== null && e.gamma !== null) gravity(...TILT.upFromEuler(e.beta, e.gamma), screenAngle()); });
  }
  async function holdScreen() {                               // full screen, landscape, stays awake
    try { if (!native && document.documentElement.requestFullscreen) await document.documentElement.requestFullscreen(); } catch (e) { /* optional */ }
    try { await screen.orientation.lock('landscape'); } catch (e) { /* optional */ }
    try { if (navigator.wakeLock) await navigator.wakeLock.request('screen'); } catch (e) { /* the Android app does this itself */ }
  }

  // ---------- connection ----------
  function connect(code) {
    clearTimeout(retry); ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws'); const mine = ws;
    ws.onopen = () => send({ t: 'hello', role: 'remote', room: code });
    ws.onmessage = (ev) => { let m; try { m = JSON.parse(ev.data); } catch (e) { return; } onMsg(m); };
    ws.onclose = () => {
      if (ws !== mine) return;
      if (!room) $('conn-error').textContent = 'Could not reach the TV. Check that both are on the same Wi-Fi.';
      else { $('ride-msg').textContent = 'Reconnecting…'; retry = setTimeout(() => connect(room), 900); }
    };
  }
  function join() {
    const c = $('code-input').value.trim().toUpperCase(); if (c.length !== 4) { $('conn-error').textContent = 'The code has 4 letters or numbers.'; return; }
    $('conn-error').textContent = 'Connecting…'; $('code-input').blur(); askTilt(); holdScreen(); connect(c);
  }
  $('join-btn').onclick = join; $('code-input').onkeydown = (e) => { if (e.key === 'Enter') join(); };
  $('code-input').oninput = (e) => { e.target.value = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''); };

  function onMsg(m) {
    if (m.t === 'welcome') { room = m.room; lastX = 9; history.replaceState(null, '', '/remote?room=' + room); $('conn-error').textContent = ''; view(); }
    else if (m.t === 'err') { if (room && /not found/i.test(m.msg)) { room = null; view(); } $('conn-error').textContent = m.msg; const w = ws; ws = null; w.close(); }
    else if (m.t === 's') { const ch = m.st !== st.st || m.tr !== st.tr || m.mu !== st.mu; st = m; if (ch) view(); live(); }
    else if (m.t === 'tv' && !m.on) $('ride-msg').textContent = 'Waiting for the TV…';
    else if (m.t === 'e') {
      if (m.k === 'go') steering.calibrate();                 // however you hold it at GO is "straight"
      buzz({ crash: [120, 40, 200], coin: 12, boost: 60, land: 35, scrape: [40, 20, 40], block: [60, 30, 60], slip: [25, 25, 25, 25, 25], tick: 25, go: 90, finish: [80, 60, 80, 60, 260], shield: 40, magnet: 40 }[m.k] || 0);
    }
  }

  // ---------- screens ----------
  const fmt = (t) => Math.floor(t / 60) + ':' + ('0' + (t % 60).toFixed(1)).slice(-4);
  $('tracks').innerHTML = DEFS.map((d, i) => `<button class="card ${d.id}" data-i="${i}"><div class="art"></div><h3>${d.name}</h3><p>${d.tag}</p></button>`).join('');
  $('tracks').onclick = (e) => { const b = e.target.closest('.card'); if (b) { buzz(15); act('track', +b.dataset.i); } };
  function view() {
    const riding = st.st === 'ride' || st.st === 'paused';
    $('connect-screen').hidden = !!room; $('menu-screen').hidden = !room || riding; $('ride-screen').hidden = !room || !riding; $('pause-panel').hidden = st.st !== 'paused';
    document.querySelectorAll('#tracks .card').forEach((c, i) => c.classList.toggle('on', i === st.tr));
    $('start-btn').textContent = st.st === 'result' ? 'RIDE AGAIN' : 'START';
    $('result-line').hidden = st.st !== 'result' || !st.res; if (st.res) $('result-line').textContent = `${'★'.repeat(st.res.stars)}${'☆'.repeat(3 - st.res.stars)}  ${fmt(st.res.time)}  ·  ${st.res.coins} coins`;
    for (const id of ['menu-mute', 'pause-mute']) $(id).textContent = st.mu ? 'Sound off' : 'Sound on';
    document.body.classList.toggle('joined', !!room); if (!riding) { brakes.clear(); }
  }
  function live() {
    if (st.sp !== undefined) $('r-speed').textContent = st.sp; $('r-prog').style.transform = `scaleX(${st.pr || 0})`;
    const noTilt = performance.now() - lastTilt > 1500; $('arrows').hidden = !noTilt; $('wheel').hidden = noTilt;
    $('ride-msg').textContent = st.dn ? 'Crash! Getting back on…' : st.ph === 'count' ? 'Hold it straight…' : noTilt ? 'Tilt needs the BR Remote app' : 'Look at the TV';
  }
  $('start-btn').onclick = () => { buzz(20); if (!tilt) askTilt(); holdScreen(); act('start'); };
  $('pause-btn').onclick = () => act('pause'); $('resume-btn').onclick = () => { act('resume'); }; $('restart-btn').onclick = () => act('restart'); $('tracks-btn').onclick = () => act('lobby');
  $('menu-mute').onclick = $('pause-mute').onclick = () => act('mute');
  $('center-btn').onclick = () => { steering.calibrate(); buzz(30); };
  window.__brBack = () => { if (st.st === 'ride' && room) { act('pause'); return true; } if (room && (st.st === 'paused' || st.st === 'result')) { act('lobby'); return true; } return false; };
  document.addEventListener('visibilitychange', () => { if (document.hidden && st.st === 'ride') act('pause'); });

  function hold(el, on, off) {
    el.addEventListener('pointerdown', (e) => { e.preventDefault(); try { el.setPointerCapture(e.pointerId); } catch (x2) { /* synthetic */ } el.classList.add('held'); on(); });
    for (const n of ['pointerup', 'pointercancel', 'lostpointercapture']) el.addEventListener(n, () => { el.classList.remove('held'); off(); });
  }
  document.querySelectorAll('[data-brake]').forEach((b) => hold(b, () => { brakes.add(b); buzz(20); tick(true); }, () => { brakes.delete(b); tick(true); }));
  hold($('left-btn'), () => { arrow = -1; }, () => { arrow = 0; }); hold($('right-btn'), () => { arrow = 1; }, () => { arrow = 0; });
  document.addEventListener('contextmenu', (e) => e.preventDefault()); document.addEventListener('gesturestart', (e) => e.preventDefault());

  // ---------- 30 times a second: send steering ----------
  function tick(now) {
    const noTilt = performance.now() - lastTilt > 1500; if (noTilt) x += (arrow * 0.8 - x) * 0.35;
    if (st.st !== 'ride' || !room) return;
    const b = brakes.size ? 1 : 0, t = performance.now(), v = Math.round(x * 1000) / 1000;
    $('wheel').firstElementChild.style.transform = `rotate(${(-steering.angle()).toFixed(1)}deg)`;
    if (now === true || Math.abs(v - lastX) > 0.004 || b !== lastB || t - sent > 200) { sent = t; lastX = v; lastB = b; send({ t: 'i', x: v, b }); }
  }
  setInterval(tick, 33);

  const pre = new URLSearchParams(location.search).get('room'); if (pre) { $('code-input').value = pre.toUpperCase().slice(0, 4); $('conn-error').textContent = 'Connecting…'; askTilt(); connect($('code-input').value); }
  window.__brRemote = { steering, get x() { return x; }, get state() { return st; } };
})();
