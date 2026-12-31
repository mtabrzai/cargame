'use strict';
// TV side: menu, ride, HUD, results. The game runs here; the phone sends steering and brake.
(() => {
  if (window.__tooOld) return;
  const $ = (id) => document.getElementById(id), TR = window.BRTracks, SIM = window.BRSim;
  const q = new URLSearchParams(location.search);
  const sound = new window.BRSound(), cockpit = new window.BRLink.Cockpit(); let stage;
  try { stage = new window.BRScene.Stage($('game')); } catch (e) { $('loading').textContent = 'This TV cannot show 3D graphics right now. Restart the TV and try again.'; $('loading').className = 'on'; throw e; }
  let mode = 'lobby', sel = 0, track = null, ride = null, demo = null, ws = null, room = '', ip = '';
  let last = 0, sentAt = 0, keyAt = -1e9, resume = 0, popT = 0, resultInfo = null, loadTimer = 0, loading = false;
  let pausedBy = '', pausedAt = 0, replaced = false, weakUntil = 0;
  const keys = {};
  const store = { get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }, set(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* private mode */ } } };
  // The pairing code outlives the app, so phones that know it connect by themselves next time
  const app = window.Android || {}, inApp = typeof app.recall === 'function';
  const savedCode = () => (inApp ? app.recall('code') : store.get('code3d')) || '';
  const saveCode = (c) => { if (inApp) app.remember('code', c); else store.set('code3d', c); };
  const fmt = (t) => Math.floor(t / 60) + ':' + ('0' + (t % 60).toFixed(1)).slice(-4);
  const best = (id) => { const v = parseFloat(store.get('best3d.' + id)); return isFinite(v) ? v : null; };
  const starsOf = (id) => parseInt(store.get('stars3d.' + id) || '0', 10);

  // ---------- track loading ----------
  function load(i, then) {
    clearTimeout(loadTimer);
    if (track && track.index === i) { if (then) then(); return; }
    $('loading').classList.add('on'); loading = true; push(true);
    loadTimer = setTimeout(() => {                            // let the "building" text paint first, and tell the phone
      track = TR.build(i); stage.setTrack(track); newDemo(); drawMapBase(); last = 0; loading = false;
      $('loading').classList.remove('on'); if (then) then(); else push(true);
    }, 60);
  }
  function newDemo() { demo = new SIM.Ride(track); demo.count = 0.01; demo.safe = 1e9; }

  function show() {
    $('lobby').hidden = mode !== 'lobby'; $('hud').hidden = mode !== 'ride'; $('result').hidden = mode !== 'result'; $('paused').hidden = mode !== 'paused';
    if (mode === 'lobby') renderLobby();
  }
  function renderLobby() {
    $('cards').innerHTML = TR.DEFS.map((d, i) => `<div class="card ${d.id}${i === sel ? ' on' : ''}"><div class="art"></div><h3>${d.name}</h3><p>${d.tag}</p><div class="meta"><span>${'★'.repeat(starsOf(d.id))}${'☆'.repeat(3 - starsOf(d.id))}</span><span>${best(d.id) ? fmt(best(d.id)) : ['Easy', 'Medium', 'Hard'][d.level - 1]}</span></div></div>`).join('');
    renderPair();
  }
  function renderPair() {
    const n = cockpit.phones.length;
    $('code').textContent = room || '····'; $('pair').classList.toggle('ok', n > 0);
    $('pairtext').textContent = replaced ? 'The game was opened on another screen. Press OK to use this one.'
      : n > 1 ? `${n} phones connected. Whoever presses START steers.`
      : n && performance.now() < weakUntil ? 'Phone connected, but its Wi-Fi is weak. Move closer to the router for smooth steering.'
      : n ? 'Phone connected. Turn it and watch the handlebar here. Choose a track, then press START.'
      : 'Open the BR Remote app on your phone. It finds this TV by itself. The first time, enter this code.';
    $('address').textContent = n || replaced || !ip ? '' : `If it cannot find the TV: ${ip}:${location.port || 80}`;
  }
  function choose(i) {
    if (mode !== 'lobby' && mode !== 'result') return;
    sel = ((i % 4) + 4) % 4; mode = 'lobby'; sound.event({ k: 'pick' }); show(); sound.playSong(TR.DEFS[sel].id);
    clearTimeout(loadTimer); loadTimer = setTimeout(() => load(sel), 350); push(true);
  }
  function start(phone) {
    sound.unlock();
    load(sel, () => { ride = new SIM.Ride(track); resultInfo = null; mode = 'ride'; resume = 0; pausedBy = ''; cockpit.take(phone); sound.playSong(track.id); stage.camD = 0; show(); push(true); });
  }
  // by: 'link' = the phone went quiet (carries on by itself when it is back), 'phone' or 'tv' = someone pressed pause
  function pause(by) {
    const change = mode === 'paused' && pausedBy === 'link' && by !== 'link';   // someone decided: do not carry on by itself
    if (!change && (mode !== 'ride' || ride.status === 'finish')) return;
    mode = 'paused'; pausedBy = by; pausedAt = performance.now(); show(); renderPause(); push(true);
  }
  function renderPause() {
    const link = pausedBy === 'link';
    $('pausetitle').textContent = link ? 'Waiting for your phone…' : 'Paused';
    $('pausetext').textContent = link ? 'The ride carries on by itself when the phone is back. Or press OK on the TV remote to ride without it.' : 'Press RESUME on your phone, or OK on the TV remote';
  }
  function unpause() { if (mode !== 'paused') return; mode = 'ride'; pausedBy = ''; resume = 1.8; cockpit.fresh(); show(); push(true); }
  function phoneIsBack() {                                     // only straight after losing it; later someone should say they are ready
    if (mode !== 'paused' || pausedBy !== 'link') return;
    if (performance.now() - pausedAt < 90000) unpause(); else { pausedBy = 'phone'; renderPause(); push(true); }
  }
  function toLobby() { mode = 'lobby'; ride = null; newDemo(); show(); push(true); }

  function finished() {
    const T = track, prev = best(T.id), record = !prev || ride.time < prev;
    if (record) store.set('best3d.' + T.id, ride.time.toFixed(2));
    if (ride.stars > starsOf(T.id)) store.set('stars3d.' + T.id, ride.stars);
    resultInfo = { stars: ride.stars, time: ride.time, coins: ride.coins, total: T.coinTotal, crashes: ride.crashes, record };
    $('stars').innerHTML = [1, 2, 3].map((n) => `<i class="${n <= ride.stars ? 'on' : ''}" style="animation-delay:${n * 0.25}s">★</i>`).join('');
    const need = Math.ceil(T.coinTotal * 0.6);
    $('rows').innerHTML = [['Time', fmt(ride.time) + (record ? ' — new best!' : '')], [(ride.onTime ? '★ ' : '☆ ') + 'Beat ' + fmt(T.def.parS), ride.onTime ? 'Yes' : 'Not yet'],
      [(ride.rich ? '★ ' : '☆ ') + `Collect ${need} coins`, `${ride.coins} of ${T.coinTotal}`], ['Crashes', ride.crashes]].map((r) => `<tr><td>${r[0]}</td><td>${r[1]}</td></tr>`).join('');
    setTimeout(() => { if (ride && ride.status === 'finish' && mode === 'ride') { mode = 'result'; show(); push(true); } }, 2600);
  }

  // ---------- phone link ----------
  function send(o) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(o)); }
  function connect(code) {
    ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws');
    ws.onopen = () => send({ t: 'hello', role: 'display', room: code || '' });
    ws.onmessage = (ev) => { let m; try { m = JSON.parse(ev.data); } catch (e) { return; } onMsg(m); };
    const mine = ws; ws.onclose = () => { if (ws === mine) setTimeout(() => { if (ws === mine) connect(room); }, 300); };
  }
  function onMsg(m) {
    if (m.t === 'welcome') { room = m.room; ip = m.ip || ''; replaced = false; saveCode(room); if (mode === 'lobby') renderPair(); push(true); }
    else if (m.t === 'replaced') { ws = null; replaced = true; pause('tv'); if (mode === 'lobby') renderPair(); }
    else if (m.t === 'peers') {
      const change = cockpit.set(m.ids || []);
      if (change === 'gone') pause('link'); else if (change === 'back') phoneIsBack();
      if (mode === 'lobby') renderPair(); push(true);
    } else if (m.t === 'i') {
      const x = Math.max(-1, Math.min(1, +m.x || 0));
      if (mode === 'lobby') { $('bar3').style.transform = `rotate(${(x * 32).toFixed(1)}deg)`; return; }   // shows at once that phone and TV are in sync
      if (!cockpit.hear(m.id)) return;
      if (mode === 'paused') phoneIsBack();
      if (ride && !keysHeld()) { ride.steer = x; ride.brake = !!m.b; }
    } else if (m.t === 'l') {
      if (m.w && (m.id === cockpit.driver || mode === 'lobby')) weakUntil = performance.now() + 4000;
      if (mode === 'lobby') renderPair();
    } else if (m.t === 'a') {
      activeAt = performance.now();
      if (m.a === 'start' && (mode === 'lobby' || mode === 'result')) start(m.id);
      else if (m.a === 'restart' && mode !== 'lobby') start(m.id);
      else if (m.a === 'track') choose(+m.n || 0);
      else if (m.a === 'pause') pause('phone'); else if (m.a === 'resume') { cockpit.take(m.id); unpause(); }
      else if (m.a === 'take' && mode !== 'lobby') { cockpit.take(m.id); push(true); if (mode === 'paused' && pausedBy === 'link') unpause(); }
      else if (m.a === 'lobby' && mode !== 'lobby') toLobby();
      else if (m.a === 'mute') { sound.unlock(); sound.setMuted(!sound.muted); store.set('mute', sound.muted ? '1' : ''); push(true); }
    }
  }
  const keysHeld = () => !!(keys.ArrowLeft || keys.ArrowRight || keys.ArrowDown);
  function push(force) {
    const now = performance.now(); if (!force && now - sentAt < 100) return; sentAt = now;
    const r = ride, s = { t: 's', st: mode, tr: sel, mu: sound.muted ? 1 : 0, d: cockpit.driver || '', ld: loading ? 1 : 0, hid: document.hidden ? 1 : 0 };
    if (mode === 'paused') s.pw = pausedBy; if (mode === 'ride' && resume > 0) s.rs = 1;
    if (r && mode !== 'lobby') Object.assign(s, { ph: r.status, sp: Math.round(r.v * 3.6), tm: +r.time.toFixed(1), c: r.coins, pr: +Math.min(1, r.s / track.L).toFixed(3), dn: r.down > 0 ? 1 : 0 });
    if (mode === 'result' && resultInfo) s.res = resultInfo;
    send(s);
  }

  // ---------- TV remote / keyboard ----------
  addEventListener('keydown', (e) => {
    sound.unlock(); activeAt = performance.now(); const k = e.key === 'MediaPlayPause' ? 'Enter' : e.key, ok = k === 'Enter' || k === ' ';
    if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', ' ', 'Enter'].includes(k)) e.preventDefault();
    if (e.repeat) return; keys[k] = true; if (keysHeld()) keyAt = performance.now();
    if (replaced) { if (ok) { replaced = false; connect(room); renderPair(); } return; }
    if (mode === 'lobby') { if (k === 'ArrowLeft') choose(sel - 1); else if (k === 'ArrowRight') choose(sel + 1); else if (ok) start(); else if (k === 'ArrowUp') send({ t: 'newcode' }); }
    else if (mode === 'result') { if (ok) start(); else if (k === 'ArrowLeft' || k === 'ArrowRight' || k === 'Escape') toLobby(); }
    else if (mode === 'paused') { if (ok) { if (!cockpit.here()) cockpit.take(null); unpause(); } else if (k === 'Escape') toLobby(); }
    else if (k === 'Escape' || ok) pause('tv');
    if (k === 'm') onMsg({ t: 'a', a: 'mute' });
  });
  addEventListener('keyup', (e) => { keys[e.key] = false; });
  addEventListener('pointerdown', () => sound.unlock());
  addEventListener('resize', () => stage.resize());
  document.addEventListener('visibilitychange', () => { if (document.hidden) { pause('tv'); if (sound.ctx) sound.ctx.suspend(); } else if (sound.ctx) sound.ctx.resume(); push(true); });
  // The phone keeps hearing from us even when nothing is being drawn. And the TV may go to sleep after 10 idle minutes.
  let activeAt = performance.now(), awake = null;
  setInterval(() => {
    push(); const t = performance.now(); if (mode === 'ride') activeAt = t;
    const on = t - activeAt < 600000; if (on !== awake && typeof app.awake === 'function') app.awake(on); awake = on;
  }, 400);
  window.__brBack = () => { if (mode === 'ride') { pause('tv'); return true; } if (mode === 'paused' || mode === 'result') { toLobby(); return true; } return false; };

  // ---------- HUD ----------
  let mapFit = null, mapBase = null;
  function drawMapBase() {
    const T = track; let x0 = 1e9, x1 = -1e9, z0 = 1e9, z1 = -1e9; const n = Math.floor(T.L / T.DS);
    for (let i = 0; i <= n; i++) { x0 = Math.min(x0, T.X[i]); x1 = Math.max(x1, T.X[i]); z0 = Math.min(z0, T.Z[i]); z1 = Math.max(z1, T.Z[i]); }
    const k = 220 / Math.max(x1 - x0, z1 - z0); mapFit = (i) => [130 + (T.X[i] - (x0 + x1) / 2) * k, 130 + (T.Z[i] - (z0 + z1) / 2) * k];
    mapBase = document.createElement('canvas'); mapBase.width = mapBase.height = 260; const g = mapBase.getContext('2d'); g.lineJoin = 'round';
    for (const [w, c] of [[11, 'rgba(8,12,24,.75)'], [5, '#fff']]) { g.beginPath(); for (let i = 0; i <= n; i += 4) g.lineTo(...mapFit(i)); g.lineWidth = w; g.strokeStyle = c; g.stroke(); }
    const f = mapFit(n); g.fillStyle = '#e23a2e'; g.fillRect(f[0] - 6, f[1] - 6, 12, 12);
  }
  let hudT = 0;
  function hud(dt) {
    const r = ride, T = track; $('steerbar').firstElementChild.style.transform = `translateX(${(r.steer * 50).toFixed(1)}%)`;
    $('rush').style.opacity = r.boost > 0 ? 1 : 0;
    $('weak').className = performance.now() < weakUntil ? 'on' : '';
    if ((hudT += dt) < 0.08) return; hudT = 0;
    $('time').textContent = fmt(r.time); $('par').textContent = 'Star time ' + fmt(T.def.parS); $('coins').textContent = `${r.coins}/${T.coinTotal}`; $('speed').textContent = Math.round(r.v * 3.6);
    const p = Math.min(1, r.s / T.L); $('fill').style.transform = `scaleX(${p})`; $('dot').style.left = p * 100 + '%';
    let bend = 0; for (let s = r.s + 28; s < r.s + 75; s += 6) { const k = T.curv(s); if (Math.abs(k) > Math.abs(bend)) bend = k; }
    const hard = Math.abs(bend) > 0.0195, b = $('bend'), on = Math.abs(bend) > 0.009 && r.status === 'ride';
    b.className = on ? (hard ? 'on hard' : 'on') : ''; if (on) b.textContent = (bend > 0 ? '❯❯' : '❮❮') + (hard ? ' sharp' : '');
    $('b-shield').className = r.shield ? 'on' : ''; $('b-magnet').className = r.magnet > 0 ? 'on' : ''; $('b-boost').className = r.boost > 0 ? 'on' : '';
    const g = $('map').getContext('2d'); g.clearRect(0, 0, 260, 260); g.drawImage(mapBase, 0, 0); const m = mapFit(Math.min(T.n - 1, Math.round(r.s / T.DS)));
    g.beginPath(); g.arc(m[0], m[1], 10, 0, 7); g.fillStyle = '#ffd02e'; g.fill(); g.lineWidth = 3; g.strokeStyle = '#111'; g.stroke();
  }
  const HIT = { rock: 'Rock!', log: 'Log!', boulder: 'Rolling boulder!', goat: 'Mind the goat!', camel: 'Camel crossing!', crab: 'Crab attack!', ball: 'Beach ball!', drone: 'Drone!', tumbleweed: 'Tumbleweed!' };
  const POP = { shield: 'Shield on', magnet: 'Coin magnet', boost: 'Boost!', ramp: 'Jump!', slip: 'Slippery!', block: 'Shield saved you' };
  function pop(text, bad) { const e = $('pop'); e.textContent = text; e.className = ''; void e.offsetWidth; e.className = bad ? 'on bad' : 'on'; popT = 1.2; }
  function big(text) { const e = $('big'); e.textContent = text; e.className = ''; void e.offsetWidth; e.className = 'on'; }

  function handle(events) {
    for (const e of events) {
      sound.event(e); stage.event(e, ride);
      if (e.k === 'tick' && e.n > 0) big(e.n > 3 ? 3 : e.n); if (e.k === 'go') big('GO!');
      if (POP[e.k]) pop(POP[e.k]); if (e.k === 'crash') pop(HIT[e.kind] || 'Crash!', true); if (e.k === 'finish') { big('FINISH!'); finished(); }
      if (['tick', 'go', 'coin', 'crash', 'block', 'scrape', 'land', 'boost', 'finish', 'slip', 'shield', 'magnet'].includes(e.k)) send({ t: 'e', k: e.k });
    }
  }

  // ---------- main loop ----------
  let wasResuming = false, slow = 0;
  function frame(now) {
    requestAnimationFrame(frame); if (!track) return;
    const real = last ? (now - last) / 1000 : 0.016, dt = Math.min(0.1, real); last = now;
    let r = demo;
    if (ride && mode !== 'lobby') {
      r = ride;
      if (keysHeld() || !cockpit.driver) {                     // the TV remote steers when it is used, or when there is no phone
        const t = (keys.ArrowRight ? 1 : 0) - (keys.ArrowLeft ? 1 : 0); r.steer += (t * 0.8 - r.steer) * Math.min(1, 10 * dt); r.brake = !!keys.ArrowDown;
      }
      const busy = Math.max(real, slow) * 1000; slow = real;   // the last two pictures: one slow moment must not be blamed on the phone
      if (mode === 'ride' && r.status !== 'finish' && now - keyAt > 3000 && cockpit.quiet(busy)) pause('link');   // never ride on alone
      if (q.has('bot') && r.status === 'ride') { cockpit.take(null); SIM.autopilot(r); }
      if (mode !== 'paused') {
        if (resume > 0) { wasResuming = true; const a = Math.ceil(resume / 0.6), step = Math.min(real, 0.6); resume -= step; const b = Math.ceil(resume / 0.6); if (b > 0 && (a !== b || resume + step >= 1.8)) { big(b); sound.event({ k: 'tick' }); } }
        else { if (wasResuming) { wasResuming = false; send({ t: 'e', k: 'on' }); } r.update(dt); }
      }
      handle(r.events.splice(0)); hud(dt); sound.ride(r, mode === 'ride' && resume <= 0);
    } else {
      SIM.autopilot(demo); demo.safe = 5; demo.update(dt); demo.events.length = 0; if (demo.status === 'finish' && demo.v < 6) newDemo(); r = demo; $('rush').style.opacity = 0; sound.ride(r, false);
    }
    if (popT > 0 && (popT -= dt) <= 0) $('pop').className = '';
    stage.render(r, dt, { orbit: mode === 'result', fixed: q.has('fixed') }); push();
  }

  if (store.get('mute')) sound.setMuted(true);
  sel = Math.max(0, TR.DEFS.findIndex((d) => d.id === q.get('track')));
  sound.unlock(); sound.playSong(TR.DEFS[sel].id); show(); connect(savedCode()); load(sel, () => { if (q.has('auto')) start(); }); requestAnimationFrame(frame);
  window.__br = { get ride() { return ride; }, get mode() { return mode; }, get track() { return track; }, get code() { return room; }, get pausedBy() { return pausedBy; }, get pausedAt() { return Date.now() - performance.now() + pausedAt; }, get resuming() { return resume > 0; }, cockpit, stage, sound };
})();
