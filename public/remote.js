'use strict';

(() => {
  const $ = (id) => document.getElementById(id);
  const connectScreen = $('connect-screen');
  const playScreen = $('play-screen');
  const codeInput = $('code-input');
  const joinBtn = $('join-btn');
  const connError = $('conn-error');
  const track = $('track');
  const bikeInd = $('bike-ind');
  const startBtn = $('start-btn');
  const tiltBtn = $('tilt-btn');
  const leftBtn = $('left-btn');
  const rightBtn = $('right-btn');
  const gasBtn = $('gas-btn');
  const brakeBtn = $('brake-btn');
  const rRoom = $('r-room');
  const rScore = $('r-score');
  const rLives = $('r-lives');
  const rSpd = $('r-spd');
  const remoteStatus = $('remote-status');

  const CRUISE_V = 0.55;
  const GAS_V = 1.0;
  const BRAKE_V = 0.12;
  const TILT_DEADZONE_DEG = 2.5;
  const TILT_RANGE_DEG = 28;
  const TILT_EMA = 0.22;

  let ws = null;
  let room = null;
  let st = { st: 'lobby', sc: 0, lv: 3, sp: 0 };
  let myX = 0.5;
  let lastSent = 0;
  let tiltOn = false;
  let tiltFiltered = 0;
  let gasHeld = false;
  let brakeHeld = false;
  let vTarget = CRUISE_V;
  let lastVSent = -1;

  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }

  function send(obj) {
    if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj));
  }

  function sendInput(x, force) {
    const now = performance.now();
    if (!force && now - lastSent < 30) return;
    if (!force && Math.abs(x - myX) < 0.004) return;
    lastSent = now;
    myX = clamp(x, 0, 1);
    bikeInd.style.left = (myX * 100).toFixed(1) + '%';
    send({ t: 'i', x: myX });
  }

  function sendSpeed(force) {
    const v = gasHeld ? GAS_V : brakeHeld ? BRAKE_V : CRUISE_V;
    vTarget = v;
    gasBtn.classList.toggle('held', gasHeld);
    brakeBtn.classList.toggle('held', brakeHeld);
    if (force || Math.abs(v - lastVSent) > 0.01) {
      lastVSent = v;
      send({ t: 'v', v });
    }
  }

  function connect(code) {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    ws = new WebSocket(`${proto}://${location.host}/ws`);
    ws.onopen = () => send({ t: 'hello', role: 'remote', room: code });
    ws.onmessage = (ev) => {
      let m;
      try { m = JSON.parse(ev.data); } catch { return; }
      onMsg(m);
    };
    ws.onclose = () => {
      if (!room) {
        connError.textContent = 'Could not reach the server. Check the address and that the phone and the TV are on the same Wi-Fi.';
      } else {
        remoteStatus.textContent = 'Disconnected — reconnecting…';
        setTimeout(() => { if (room) connect(room); }, 1200);
      }
    };
    ws.onerror = () => { try { ws.close(); } catch { /* ignore */ } };
  }

  function onMsg(m) {
    if (m.t === 'welcome') {
      room = m.room;
      rRoom.textContent = room;
      connError.textContent = '';
      connectScreen.hidden = true;
      playScreen.hidden = false;
      history.replaceState(null, '', '/remote?room=' + room);
      sendInput(myX, true);
      sendSpeed(true);
    } else if (m.t === 'err') {
      const msg = m.msg || 'Connection error';
      if (room) remoteStatus.textContent = msg;
      else connError.textContent = msg;
    } else if (m.t === 's') {
      st = m;
      rScore.textContent = String(m.sc);
      rLives.textContent = '♥'.repeat(Math.max(m.lv, 0)) || '—';
      rSpd.textContent = Math.round((m.sp || 0) * 100) + '%';
      if (m.st === 'lobby') remoteStatus.textContent = 'Connected — press START when ready.';
      else if (m.st === 'serve') remoteStatus.textContent = 'Get ready…';
      else if (m.st === 'play') remoteStatus.textContent = 'Ride! Tilt left/right to steer, GAS/BRAKE for speed.';
      else if (m.st === 'over') remoteStatus.textContent = `Game over — score ${m.sc}. Press START again.`;
      startBtn.textContent = (m.st === 'play' || m.st === 'serve') ? 'RESTART' : 'START';
    } else if (m.t === 'e') {
      if (m.k === 'crash' && navigator.vibrate) navigator.vibrate([90, 40, 90]);
      if (m.k === 'coin' && navigator.vibrate) navigator.vibrate(15);
      if (m.k === 'over' && navigator.vibrate) navigator.vibrate([120, 60, 120, 60, 200]);
    }
  }

  function join() {
    const code = codeInput.value.trim().toUpperCase();
    if (code.length !== 4) {
      connError.textContent = 'Enter the 4-letter code from the TV.';
      return;
    }
    connError.textContent = 'Connecting…';
    connect(code);
  }

  joinBtn.addEventListener('click', join);
  codeInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') join();
  });
  codeInput.addEventListener('input', () => {
    codeInput.value = codeInput.value.toUpperCase().replace(/[^A-Z0-9]/g, '');
  });

  const prefill = new URLSearchParams(location.search).get('room');
  if (prefill) {
    codeInput.value = prefill.toUpperCase().slice(0, 4);
    join();
  } else {
    codeInput.focus();
  }

  function bindHold(btn, set) {
    btn.addEventListener('pointerdown', (e) => { e.preventDefault(); set(true); });
    btn.addEventListener('pointerup', () => set(false));
    btn.addEventListener('pointercancel', () => set(false));
    btn.addEventListener('pointerleave', () => set(false));
    btn.addEventListener('contextmenu', (e) => e.preventDefault());
  }
  bindHold(gasBtn, (v) => { gasHeld = v; sendSpeed(false); });
  bindHold(brakeBtn, (v) => { brakeHeld = v; sendSpeed(false); });
  setInterval(() => sendSpeed(false), 400);

  let leftHeld = false;
  let rightHeld = false;
  const NUDGE = 1.6;
  setInterval(() => {
    const dir = (rightHeld ? 1 : 0) - (leftHeld ? 1 : 0);
    if (dir !== 0) sendInput(myX + dir * NUDGE / 60, false);
  }, 16);
  bindHold(leftBtn, (v) => { leftHeld = v; });
  bindHold(rightBtn, (v) => { rightHeld = v; });
  window.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowLeft') leftHeld = true;
    else if (e.key === 'ArrowRight') rightHeld = true;
    else if (e.key === 'ArrowUp') { gasHeld = true; sendSpeed(false); }
    else if (e.key === 'ArrowDown') { brakeHeld = true; sendSpeed(false); }
  });
  window.addEventListener('keyup', (e) => {
    if (e.key === 'ArrowLeft') leftHeld = false;
    else if (e.key === 'ArrowRight') rightHeld = false;
    else if (e.key === 'ArrowUp') { gasHeld = false; sendSpeed(false); }
    else if (e.key === 'ArrowDown') { brakeHeld = false; sendSpeed(false); }
  });

  function tiltToInput(rawDeg) {
    if (!isFinite(rawDeg)) return;
    tiltFiltered = tiltFiltered * (1 - TILT_EMA) + rawDeg * TILT_EMA;
    if (Math.abs(tiltFiltered) < TILT_DEADZONE_DEG) {
      sendInput(0.5);
      return;
    }
    const signed = clamp(tiltFiltered, -TILT_RANGE_DEG, TILT_RANGE_DEG);
    sendInput(0.5 + signed / (2 * TILT_RANGE_DEG));
  }

  async function enableTilt() {
    try {
      if (typeof DeviceOrientationEvent !== 'undefined' &&
          typeof DeviceOrientationEvent.requestPermission === 'function') {
        const res = await DeviceOrientationEvent.requestPermission();
        if (res !== 'granted') {
          tiltBtn.textContent = 'Tilt permission denied';
          return;
        }
      }
      window.addEventListener('deviceorientation', (e) => {
        if (!tiltOn) return;
        if (e.gamma == null) return;
        const angle = (screen.orientation && typeof screen.orientation.angle === 'number')
          ? screen.orientation.angle : 0;
        const sign = angle === -90 || angle === 270 ? -1 : 1;
        tiltToInput(e.gamma * sign);
      });
      tiltOn = true;
      tiltFiltered = 0;
      tiltBtn.textContent = 'Tilt: ON';
    } catch {
      tiltBtn.textContent = 'Tilt not available';
    }
  }
  tiltBtn.addEventListener('click', () => {
    if (tiltOn) {
      tiltOn = false;
      tiltFiltered = 0;
      tiltBtn.textContent = 'Enable tilt';
      sendInput(0.5, true);
    } else {
      enableTilt();
    }
  });

  window.__brTilt = function (gammaDeg) {
    if (!tiltOn || typeof gammaDeg !== 'number' || !isFinite(gammaDeg)) return;
    tiltToInput(gammaDeg);
  };
  if (window.Android && typeof Android.tiltSupported === 'function') {
    try {
      if (Android.tiltSupported()) {
        tiltOn = true;
        tiltBtn.textContent = 'Tilt: ON';
      }
    } catch (e) { /* not running inside the APK */ }
  }

  startBtn.addEventListener('click', () => {
    send({ t: 'a', a: st.st === 'lobby' || st.st === 'over' ? 'start' : 'restart' });
  });

  document.addEventListener('gesturestart', (e) => e.preventDefault());
})();
