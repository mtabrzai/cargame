'use strict';
// Phone side: the handlebar. The player looks at the TV, so everything here works without looking.
// The connection itself lives in link.js; this file shows it and feeds it.
(() => {
  if (window.__tooOld) return;
  const $ = (id) => document.getElementById(id), TILT = window.BRTilt, DEFS = window.BRTracks.DEFS;
  const app = window.Android || {}, can = (f) => typeof app[f] === 'function', clock = () => performance.now();
  const native = can('tiltSupported') && app.tiltSupported(), steering = new TILT.Steering(), brakes = new Set();

  // Kept on the phone (by the app, or else by the browser): its own name tag and the codes of TVs it knows
  const store = {
    get(k) { try { return (can('recall') ? app.recall(k) : localStorage.getItem('br.' + k)) || ''; } catch (e) { return ''; } },
    set(k, v) { try { if (can('remember')) app.remember(k, v); else localStorage.setItem('br.' + k, v); } catch (e) { /* private mode */ } },
  };
  const myId = store.get('phone') || Array.from({ length: 10 }, () => 'abcdefghijkmnpqrstuvwxyz23456789'[Math.floor(Math.random() * 32)]).join('');
  store.set('phone', myId);
  const known = () => store.get('codes').split(',').filter((c) => /^[A-Z2-9]{4}$/.test(c));

  let st = null, typed = '', byHand = false, straight = false, x = 0, arrow = 0, tiltAt = -1e9, sentAt = 0, lastX = 9, lastB = -1, startAt = -1e9, soughtAt = 0, told = 0;
  const link = new window.BRLink.PhoneLink({ base: location.origin, id: myId, change: () => view(), message: onMsg, hidden: () => document.hidden });
  const buzz = (p) => { try { if (!p) return; if (can('buzz')) app.buzz(String(p)); else if (navigator.vibrate) navigator.vibrate(p); } catch (e) { /* no vibration */ } };
  const riding = () => !!st && (st.st === 'ride' || st.st === 'paused'), mine = () => !!st && (!st.d || st.d === myId), tilted = () => clock() - tiltAt < 1500;

  // ---------- tilt: every new reading goes straight to the TV ----------
  const screenAngle = () => (screen.orientation && typeof screen.orientation.angle === 'number' ? screen.orientation.angle : ((window.orientation || 0) + 360) % 360);
  function gravity(ux, uy, uz, angle, at) { tiltAt = clock(); x = steering.push(TILT.rollDeg(ux, uy, uz, angle), at || tiltAt); tell(); }
  window.__brGravity = gravity;                               // called by the Android app
  let listening = false;
  async function askTilt() {
    if (native || listening) return;
    try { const D = window.DeviceOrientationEvent; if (D && D.requestPermission && (await D.requestPermission()) !== 'granted') return; } catch (e) { return; }
    listening = true;
    addEventListener('deviceorientation', (e) => { if (e.beta !== null && e.gamma !== null) gravity(...TILT.upFromEuler(e.beta, e.gamma), screenAngle(), e.timeStamp); });
  }
  async function holdScreen() {                               // browsers only: full screen, landscape, stays awake (the app does this itself)
    if (native) return;
    try { if (!document.fullscreenElement) await document.documentElement.requestFullscreen(); } catch (e) { /* optional */ }
    try { await screen.orientation.lock('landscape'); } catch (e) { /* optional */ }
    try { if (!wake) wake = await navigator.wakeLock.request('screen'); } catch (e) { /* optional */ }
  }
  // The screen stays on while riding and for 3 minutes after the last touch, not all night
  let wake = null, touchedAt = clock(), awake = null;
  addEventListener('pointerdown', () => { touchedAt = clock(); }, true);
  function stayAwake() {
    const t = clock(); if (link.state === 'on' && st && st.st === 'ride') touchedAt = t;
    const on = t - touchedAt < 180000; if (on === awake) return; awake = on;
    if (can('awake')) app.awake(on); else if (!on && wake) { try { wake.release(); } catch (e) { /* already */ } wake = null; }
  }
  function tell(now) {
    const inRide = !!st && st.st === 'ride' && mine(), inMenu = !!st && st.st === 'lobby' && tilted();   // in the menu the TV shows a small handlebar moving along
    if (!inRide && !inMenu) return;
    const t = clock(), gap = t - sentAt, b = brakes.size ? 1 : 0, v = Math.round(x * 1000) / 1000, same = v === lastX && b === lastB;
    if (!now && (gap < (inRide ? 15 : 45) || (same && gap < 100))) return;   // nothing new: still speak up 10 times a second
    if (link.steer(v, b)) { sentAt = t; lastX = v; lastB = b; }
  }

  // ---------- the code, once per TV ----------
  $('pad').innerHTML = [...'ABCDEFGHJKMNPQRSTUVWXYZ23456789'].map((c) => `<button data-c="${c}">${c}</button>`).join('') + '<button data-c="<" aria-label="Delete">⌫</button>';
  function type(c) {
    if ($('code-screen').hidden || link.state === 'joining') return;
    $('code-error').textContent = ''; buzz(10);
    typed = c === '<' ? typed.slice(0, -1) : (typed + c).slice(0, 4); boxes();
    if (typed.length === 4) { byHand = true; askTilt(); holdScreen(); link.join([typed]); }
  }
  const boxes = () => document.querySelectorAll('#boxes b').forEach((b, i) => { b.textContent = typed[i] || ''; b.className = i === typed.length ? 'next' : ''; });
  $('pad').onclick = (e) => { const b = e.target.closest('button'); if (b) type(b.dataset.c); };
  addEventListener('keydown', (e) => { const c = e.key === 'Backspace' ? '<' : e.key.toUpperCase(); if (c === '<' || /^[A-HJKMNP-Z2-9]$/.test(c)) type(c); });

  // ---------- messages from the TV ----------
  function onMsg(m) {
    if (m.t === 'welcome') { store.set('codes', [m.room, ...known().filter((c) => c !== m.room)].slice(0, 5).join(',')); typed = ''; byHand = false; lastX = 9; if (!m.tv) st = null; view(); }
    else if (m.t === 's') {
      const was = st; st = m;
      if (!was || ['st', 'tr', 'mu', 'd', 'pw', 'ld', 'hid'].some((k) => was[k] !== m[k])) view();
      live();
    } else if (m.t === 'tv') { if (!m.on) { st = null; view(); } }
    else if (m.t === 'e') {
      if (m.k === 'go' || (m.k === 'on' && !straight)) { steering.calibrate(); straight = true; }   // however you hold it at GO is "straight"
      if (mine()) buzz({ crash: [120, 40, 200], coin: 12, boost: 60, land: 35, scrape: [40, 20, 40], block: [60, 30, 60], slip: [25, 25, 25, 25, 25], tick: 25, go: 90, finish: [80, 60, 80, 60, 260], shield: 40, magnet: 40 }[m.k]);
    }
  }

  // ---------- what the phone shows ----------
  const fmt = (t) => Math.floor(t / 60) + ':' + ('0' + (t % 60).toFixed(1)).slice(-4);
  $('tracks').innerHTML = DEFS.map((d, i) => `<button class="card ${d.id}" data-i="${i}"><div class="art"></div><h3>${d.name}</h3><p>${d.tag}</p></button>`).join('');
  function cover() {                                          // a message over everything while phone and TV are not together
    const s = link.state, t = clock() - link.since;
    if (s === 'joining' && !byHand) return t < 400 ? ['', ''] : ['Connecting to the TV…', ''];
    if (s === 'wait') return ['Open Bike Ride on your TV', 'This phone connects by itself as soon as the game is open.'];
    if (s === 'lost') return t < 250 ? null : ['Reconnecting to the TV…', t < 6000 ? (riding() ? 'The ride is paused. Keep holding the phone, it carries on by itself.' : '')
      : 'Still looking. Is Bike Ride open on the TV, and is this phone on the same Wi-Fi?'];
    if (s === 'on' && !st) return t < 700 ? ['', ''] : ['Waiting for the TV…', 'This phone connects by itself as soon as the game is open.'];
    if (s === 'on' && st.hid) return ['Bike Ride is in the background', 'Open it again on the TV to carry on.'];
    return null;
  }
  function view() {
    const code = link.state === 'code' || link.state === 'idle' || (link.state === 'joining' && byHand), c = code ? null : cover();
    if (link.state === 'code' && byHand) { $('code-error').textContent = 'That code did not match. Check the TV.'; typed = ''; byHand = false; buzz([60, 40, 60]); }
    $('code-text').textContent = link.state === 'joining' ? (clock() - link.since < 5000 ? 'Connecting…' : 'Still trying. Is this phone on the same Wi-Fi as the TV?') : link.renewed ? 'The TV has a new code. Enter it once.' : 'Enter the code on your TV. You only do this once.';
    if (code) boxes();
    $('code-screen').hidden = !code;
    $('menu-screen').hidden = code || !st || riding(); $('ride-screen').hidden = code || !riding();
    $('cover').hidden = !c; if (c) { $('cover-title').textContent = c[0]; $('cover-text').textContent = c[1]; }
    const slow = c && clock() - link.since > 6000; $('cover-tv').hidden = !(slow && can('changeTv')); $('tv-btn').hidden = !can('changeTv');
    document.body.classList.toggle('joined', !code);
    if (!st) return;
    $('pause-panel').hidden = st.st !== 'paused' || !mine(); $('other-panel').hidden = !riding() || mine();
    document.querySelectorAll('#tracks .card').forEach((e, i) => e.classList.toggle('on', i === st.tr));
    const wait = st.ld || (st.st !== 'ride' && clock() - startAt < 2500); $('start-btn').classList.toggle('busy', !!wait);
    $('start-btn').textContent = st.ld ? 'LOADING…' : wait ? 'STARTING…' : st.st === 'result' ? 'RIDE AGAIN' : 'START';
    $('result-line').hidden = st.st !== 'result' || !st.res; if (st.res) $('result-line').textContent = `${'★'.repeat(st.res.stars)}${'☆'.repeat(3 - st.res.stars)}  ${fmt(st.res.time)}  ·  ${st.res.coins} coins`;
    for (const i of ['menu-mute', 'pause-mute']) $(i).textContent = st.mu ? 'Sound off' : 'Sound on';
    if (st.st !== 'ride') { brakes.clear(); document.querySelectorAll('.held').forEach((e) => e.classList.remove('held')); } else startAt = -1e9;
  }
  function live() {
    if (st.sp !== undefined) $('r-speed').textContent = st.sp; $('r-prog').style.transform = `scaleX(${st.pr || 0})`;
    const t = tilted(), g = link.signal(), weak = !!g && g.level === 'weak'; $('arrows').hidden = t; $('wheel').hidden = !t;
    $('ride-msg').textContent = st.dn ? 'Crash! Getting back on…' : st.ph === 'count' ? 'Hold it straight…' : st.rs ? 'Carrying on…' : !t ? 'Tilt needs the BR Remote app' : weak ? 'Weak Wi-Fi: move closer to the router' : 'Look at the TV';
  }

  // ---------- buttons ----------
  const click = (i, f) => { $(i).onclick = f; };
  $('tracks').onclick = (e) => { const b = e.target.closest('.card'); if (b) { buzz(15); link.press('track', +b.dataset.i); } };
  click('start-btn', () => { buzz(20); askTilt(); holdScreen(); startAt = clock(); link.press('start'); view(); });
  click('pause-btn', () => link.press('pause')); click('resume-btn', () => { buzz(20); link.press('resume'); }); click('restart-btn', () => link.press('restart')); click('tracks-btn', () => link.press('lobby'));
  click('take-btn', () => { buzz(20); askTilt(); link.press('take'); }); click('menu-mute', () => link.press('mute')); click('pause-mute', () => link.press('mute'));
  click('center-btn', () => { steering.calibrate(); straight = true; buzz(30); });
  for (const i of ['tv-btn', 'cover-tv']) click(i, () => app.changeTv());
  window.__brLost = () => link.state === 'lost';              // asked by the app before it opens the page at a new TV address
  window.__brBack = () => {                                   // the phone's Back button: pause first, then the menu, then leave
    if (link.state !== 'on' || !st || !mine()) return false;
    if (st.st === 'ride') { link.press('pause'); return true; } if (st.st === 'paused' || st.st === 'result') { link.press('lobby'); return true; } return false;
  };
  function hold(el, on, off) {
    el.addEventListener('pointerdown', (e) => { e.preventDefault(); try { el.setPointerCapture(e.pointerId); } catch (x2) { /* synthetic */ } el.classList.add('held'); on(); });
    for (const n of ['pointerup', 'pointercancel', 'lostpointercapture']) el.addEventListener(n, () => { el.classList.remove('held'); off(); });
  }
  document.querySelectorAll('[data-brake]').forEach((b) => hold(b, () => { brakes.add(b); buzz(20); tell(true); }, () => { brakes.delete(b); tell(true); }));
  hold($('left-btn'), () => { arrow = -1; }, () => { arrow = 0; }); hold($('right-btn'), () => { arrow = 1; }, () => { arrow = 0; });
  document.addEventListener('contextmenu', (e) => e.preventDefault()); document.addEventListener('gesturestart', (e) => e.preventDefault());

  // ---------- phone put away, picked up again, Wi-Fi back ----------
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { wake = null; if (st && st.st === 'ride' && mine()) link.press('pause'); } else { touchedAt = clock(); link.check(); if (riding()) holdScreen(); }
  });
  addEventListener('online', () => link.check());

  setInterval(() => {                                         // steering by buttons, the little handlebar, and speaking up when nothing changes
    if (!tilted()) x += (arrow * 0.8 - x) * 0.35;
    if (st && st.st === 'ride') $('wheel').firstElementChild.style.transform = `rotate(${(-steering.angle()).toFixed(1)}deg)`;
    tell();
  }, 33);
  setInterval(() => {
    stayAwake();
    if (link.state !== 'on' || !st) {
      view();
      if (link.state === 'lost' && can('findTv') && clock() - link.since > 6000 && clock() - soughtAt > 12000) { soughtAt = clock(); app.findTv(); }   // the TV may have a new address
      return;
    }
    const g = link.signal(); if (!g) return;
    $('link-line').textContent = g.level === 'weak' ? `Weak Wi-Fi (${g.ms} ms). Move closer to the router.` : `Connected to the TV · ${g.ms} ms`; $('link-line').className = g.level;
    if (clock() - told > 2000) { told = clock(); link.raw({ t: 'l', ms: g.ms, w: g.level === 'weak' ? 1 : 0 }); }
    if (startAt > 0 && clock() - startAt > 2500) { startAt = -1e9; view(); }
  }, 500);

  const asked = (new URLSearchParams(location.search).get('room') || '').toUpperCase(), first = [asked, ...known()].filter((c, i, a) => /^[A-Z2-9]{4}$/.test(c) && a.indexOf(c) === i);
  if (first.length) { askTilt(); link.join(first); } else view();
  window.__brRemote = { link, steering, get x() { return x; }, get state() { return st; } };
})();
