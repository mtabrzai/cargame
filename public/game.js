'use strict';

(() => {
  const W = 1920;
  const H = 1080;
  const ROAD_X = 510;
  const ROAD_W = 900;
  const LANES = 4;
  const LANE_W = ROAD_W / LANES;
  const BIKE_Y = H - 170;

  const canvas = document.getElementById('game');
  const ctx = canvas.getContext('2d');
  const statusEl = document.getElementById('status');
  const newRoomBtn = document.getElementById('newroom');

  const CAR_COLORS = ['#ef4444', '#3b82f6', '#f59e0b', '#a855f7', '#e2e8f0', '#22c55e'];

  let ws = null;
  let roomCode = new URLSearchParams(location.search).get('room') || '';
  let lanIp = null;
  let st = null;
  let lastMsgAt = 0;
  let localTarget = 0.5;
  let lastLocalInputAt = 0;
  let shake = 0;
  const particles = [];
  const popups = [];

  function randomCode() {
    const A = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
    return Array.from({ length: 4 }, () => A[Math.floor(Math.random() * A.length)]).join('');
  }

  newRoomBtn.addEventListener('click', () => {
    location.search = '?room=' + randomCode();
  });

  function connect() {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    ws = new WebSocket(`${proto}://${location.host}/ws`);
    ws.onopen = () => {
      ws.send(JSON.stringify({ t: 'hello', role: 'display', room: roomCode }));
    };
    ws.onmessage = (ev) => {
      let m;
      try { m = JSON.parse(ev.data); } catch { return; }
      onMsg(m);
    };
    ws.onclose = () => {
      statusEl.hidden = false;
      statusEl.textContent = 'Disconnected — reload the page.';
      newRoomBtn.hidden = false;
      setTimeout(connect, 1500);
    };
    ws.onerror = () => { try { ws.close(); } catch { /* ignore */ } };
  }

  function send(obj) {
    if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj));
  }

  function onMsg(m) {
    lastMsgAt = performance.now();
    if (m.t === 'welcome') {
      roomCode = m.room;
      lanIp = m.ip || null;
      history.replaceState(null, '', '?room=' + roomCode);
      statusEl.hidden = true;
      newRoomBtn.hidden = false;
    } else if (m.t === 's') {
      st = m;
      if (performance.now() - lastLocalInputAt > 2000) localTarget = m.x;
    } else if (m.t === 'e') {
      onEvent(m);
    }
  }

  function onEvent(m) {
    if (m.k === 'crash') {
      shake = 0.45;
      burst(m.x, m.y, 34, ['#f97316', '#ef4444', '#fbbf24', '#e2e8f0']);
      popups.push({ x: m.x, y: m.y - 60, text: 'CRASH!', color: '#ef4444', t: 1.2 });
      if (navigator.vibrate) navigator.vibrate(60);
    } else if (m.k === 'coin') {
      burst(m.x, m.y, 14, ['#fde047', '#facc15', '#fff7cc']);
      popups.push({ x: m.x, y: m.y - 50, text: `+${m.pts}`, color: '#facc15', t: 0.8 });
      if (navigator.vibrate) navigator.vibrate(12);
    } else if (m.k === 'level') {
      popups.push({ x: W / 2, y: H / 2 - 120, text: `LEVEL ${m.lvl}`, color: '#a3e635', t: 1.4 });
    } else if (m.k === 'over') {
      shake = 0.6;
      burst(W / 2, BIKE_Y, 50, ['#f97316', '#ef4444', '#fbbf24']);
    }
  }

  function burst(x, y, n, colors) {
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2;
      const sp = 120 + Math.random() * 520;
      particles.push({
        x, y,
        vx: Math.cos(a) * sp,
        vy: Math.sin(a) * sp,
        life: 0.5 + Math.random() * 0.7,
        max: 1.2,
        color: colors[Math.floor(Math.random() * colors.length)],
        r: 3 + Math.random() * 7,
      });
    }
  }

  window.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      lastLocalInputAt = performance.now();
      localTarget = Math.min(1, Math.max(0, localTarget + (e.key === 'ArrowRight' ? 0.06 : -0.06)));
      send({ t: 'i', x: localTarget });
    } else if (e.key === ' ' || e.key === 'Enter') {
      send({ t: 'a', a: st && (st.st === 'lobby' || st.st === 'over') ? 'start' : 'restart' });
    }
  });

  function resize() {
    canvas.width = window.innerWidth;
    canvas.height = window.innerHeight;
  }
  window.addEventListener('resize', resize);
  resize();

  function rr(x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  function drawBike(bx, lean, inv) {
    if (inv > 0 && Math.floor(performance.now() / 90) % 2 === 0) ctx.globalAlpha = 0.35;
    ctx.save();
    ctx.translate(bx, BIKE_Y);
    ctx.rotate(lean * 0.22);
    ctx.shadowColor = '#a3e635';
    ctx.shadowBlur = 22;
    rr(-9, -66, 18, 46, 8);
    ctx.fillStyle = '#111827';
    ctx.fill();
    rr(-9, 26, 18, 46, 8);
    ctx.fill();
    ctx.shadowBlur = 0;
    rr(-19, -34, 38, 72, 12);
    ctx.fillStyle = '#a3e635';
    ctx.fill();
    rr(-15, 30, 30, 26, 6);
    ctx.fillStyle = '#14532d';
    ctx.fill();
    ctx.beginPath();
    ctx.ellipse(0, -22, 12, 16, 0, 0, Math.PI * 2);
    ctx.fillStyle = '#052e16';
    ctx.fill();
    rr(-14, -8, 28, 34, 8);
    ctx.fillStyle = '#1f2937';
    ctx.fill();
    ctx.beginPath();
    ctx.arc(0, -18, 13, 0, Math.PI * 2);
    ctx.fillStyle = '#e2e8f0';
    ctx.fill();
    ctx.beginPath();
    ctx.arc(0, -18, 13, -Math.PI * 0.35, Math.PI * 0.35);
    ctx.fillStyle = '#0ea5e9';
    ctx.fill();
    ctx.restore();
    ctx.globalAlpha = 1;
  }

  function drawCar(o) {
    const x = o[0] - o[2] / 2;
    const y = o[1] - o[3] / 2;
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.5)';
    ctx.shadowBlur = 12;
    ctx.shadowOffsetY = 6;
    rr(x, y, o[2], o[3], 22);
    ctx.fillStyle = CAR_COLORS[o[4] % CAR_COLORS.length];
    ctx.fill();
    ctx.shadowColor = 'transparent';
    rr(x + 10, y + o[3] * 0.28, o[2] - 20, o[3] * 0.2, 10);
    ctx.fillStyle = 'rgba(15,23,42,0.85)';
    ctx.fill();
    rr(x + 10, y + o[3] - o[3] * 0.24, o[2] - 20, o[3] * 0.16, 10);
    ctx.fillStyle = 'rgba(224,242,254,0.9)';
    ctx.fill();
    ctx.fillStyle = 'rgba(254,249,195,0.95)';
    ctx.beginPath();
    ctx.arc(x + 14, y + o[3] - 12, 7, 0, Math.PI * 2);
    ctx.arc(x + o[2] - 14, y + o[3] - 12, 7, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  function drawCoin(c, t) {
    const pulse = 1 + Math.sin(t / 180 + c[0]) * 0.08;
    ctx.save();
    ctx.translate(c[0], c[1]);
    ctx.scale(pulse, pulse);
    ctx.shadowColor = '#facc15';
    ctx.shadowBlur = 18;
    ctx.beginPath();
    ctx.arc(0, 0, 30, 0, Math.PI * 2);
    ctx.fillStyle = '#facc15';
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.beginPath();
    ctx.arc(0, 0, 20, 0, Math.PI * 2);
    ctx.fillStyle = '#fde047';
    ctx.fill();
    ctx.fillStyle = '#a16207';
    ctx.font = 'bold 26px system-ui';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('$', 0, 1);
    ctx.restore();
  }

  let lastT = performance.now();
  function frame() {
    const now = performance.now();
    const dt = Math.min(0.05, (now - lastT) / 1000);
    lastT = now;

    if (shake > 0) shake = Math.max(0, shake - dt);

    const s = Math.min(canvas.width / W, canvas.height / H);
    const ox = (canvas.width - W * s) / 2;
    const oy = (canvas.height - H * s) / 2;

    ctx.fillStyle = '#0b0f14';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.save();
    ctx.translate(ox + (shake > 0 ? (Math.random() - 0.5) * shake * 36 : 0),
      oy + (shake > 0 ? (Math.random() - 0.5) * shake * 36 : 0));
    ctx.scale(s, s);

    ctx.fillStyle = '#14532d';
    ctx.fillRect(0, 0, W, H);
    const off = st ? st.off : 0;
    ctx.fillStyle = 'rgba(0,0,0,0.14)';
    for (let y = -(off % 280); y < H; y += 280) {
      ctx.fillRect(0, y, ROAD_X, 70);
      ctx.fillRect(ROAD_X + ROAD_W, y + 140, W - ROAD_X - ROAD_W, 70);
    }

    ctx.fillStyle = '#3f4650';
    ctx.fillRect(ROAD_X, 0, ROAD_W, H);
    ctx.fillStyle = '#f8fafc';
    ctx.fillRect(ROAD_X, 0, 10, H);
    ctx.fillRect(ROAD_X + ROAD_W - 10, 0, 10, H);
    for (let i = 1; i < LANES; i++) {
      const lx = ROAD_X + LANE_W * i;
      ctx.fillStyle = 'rgba(250,204,21,0.85)';
      for (let y = -(off % 140) - 140; y < H; y += 140) {
        ctx.fillRect(lx - 5, y, 10, 70);
      }
    }

    if (st) {
      for (const c of st.pk || []) drawCoin(c, now);
      for (const o of st.obs || []) drawCar(o);
      if (st.st !== 'lobby') drawBike(ROAD_X + st.x * ROAD_W, st.lean || 0, st.inv || 0);
      if (st.sp > 0.72 && st.st === 'play') {
        ctx.strokeStyle = `rgba(226,232,240,${0.25 + st.sp * 0.3})`;
        ctx.lineWidth = 4;
        for (let i = 0; i < 10; i++) {
          const lx = ROAD_X + Math.random() * ROAD_W;
          const ly = Math.random() * H;
          ctx.beginPath();
          ctx.moveTo(lx, ly);
          ctx.lineTo(lx, ly + 60 + st.sp * 120);
          ctx.stroke();
        }
      }
    }

    for (let i = particles.length - 1; i >= 0; i--) {
      const p = particles[i];
      p.life -= dt;
      if (p.life <= 0) { particles.splice(i, 1); continue; }
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.vy += 500 * dt;
      ctx.globalAlpha = Math.max(0, p.life / p.max);
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;

    for (let i = popups.length - 1; i >= 0; i--) {
      const p = popups[i];
      p.t -= dt;
      p.y -= 40 * dt;
      if (p.t <= 0) { popups.splice(i, 1); continue; }
      ctx.globalAlpha = Math.min(1, p.t * 2);
      ctx.fillStyle = p.color;
      ctx.font = 'bold 54px system-ui';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(p.text, p.x, p.y);
    }
    ctx.globalAlpha = 1;

    drawHud(now);
    if (st && st.st === 'lobby') drawLobby();
    else if (st && st.st === 'serve') drawCountdown();
    else if (st && st.st === 'over') drawGameOver();

    ctx.restore();
    requestAnimationFrame(frame);
  }

  function drawHud(now) {
    ctx.fillStyle = 'rgba(2,6,23,0.72)';
    ctx.fillRect(0, 0, W, 96);
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.fillStyle = '#a3e635';
    ctx.font = 'bold 40px system-ui';
    ctx.fillText('ROOM  ' + (roomCode || '····'), 40, 50);
    ctx.fillStyle = '#e2e8f0';
    ctx.font = 'bold 40px system-ui';
    ctx.fillText('SCORE ' + (st ? st.sc : 0), 560, 50);
    ctx.fillStyle = '#94a3b8';
    ctx.font = '30px system-ui';
    ctx.fillText('BEST ' + (st ? st.best : 0), 900, 52);
    ctx.fillStyle = '#ef4444';
    ctx.font = '34px system-ui';
    ctx.fillText('♥'.repeat(st ? Math.max(st.lv, 0) : 3) || '—', 1150, 52);
    ctx.fillStyle = '#facc15';
    ctx.font = 'bold 34px system-ui';
    ctx.fillText('L' + (st ? st.lvl : 1), 1400, 52);
    const sp = st ? st.sp : 0;
    ctx.fillStyle = '#1e293b';
    rr(1500, 28, 380, 36, 18);
    ctx.fill();
    ctx.fillStyle = sp > 0.8 ? '#ef4444' : sp > 0.4 ? '#a3e635' : '#38bdf8';
    if (sp > 0.01) {
      rr(1500, 28, Math.max(36, 380 * sp), 36, 18);
      ctx.fill();
    }
    ctx.fillStyle = '#e2e8f0';
    ctx.font = '24px system-ui';
    ctx.textAlign = 'center';
    ctx.fillText('SPEED', 1690, 47);
  }

  function drawLobby() {
    ctx.fillStyle = 'rgba(2,6,23,0.82)';
    ctx.fillRect(0, 0, W, H);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#a3e635';
    ctx.font = 'bold 130px system-ui';
    ctx.fillText('BIKE RIDE', W / 2, 300);
    ctx.fillStyle = '#e2e8f0';
    ctx.font = '44px system-ui';
    ctx.fillText('Enter this code in the Bike Ride remote app on your phone:', W / 2, 470);
    const code = roomCode || '····';
    const cw = 190;
    const y0 = 560;
    for (let i = 0; i < 4; i++) {
      const x0 = W / 2 - 2 * cw + i * cw;
      ctx.fillStyle = 'rgba(163,230,53,0.12)';
      rr(x0 + 8, y0, cw - 16, 220, 24);
      ctx.fill();
      ctx.strokeStyle = '#a3e635';
      ctx.lineWidth = 4;
      ctx.stroke();
      ctx.fillStyle = '#f8fafc';
      ctx.font = 'bold 150px ui-monospace, monospace';
      ctx.fillText(code[i], x0 + cw / 2, y0 + 118);
    }
    ctx.fillStyle = '#94a3b8';
    ctx.font = '34px system-ui';
    const remoteUrl = lanIp ? `http://${lanIp}:${location.port}/remote` : `${location.host}/remote`;
    ctx.fillText(`On your phone open  ${remoteUrl}  and enter the code`, W / 2, 880);
    ctx.fillText('Hold the phone horizontally — tilt left/right to steer, GAS / BRAKE buttons for speed', W / 2, 940);
  }

  function drawCountdown() {
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = 'rgba(2,6,23,0.45)';
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = '#f8fafc';
    ctx.font = 'bold 220px system-ui';
    const cd = st.cd;
    ctx.fillText(cd > 0.05 ? Math.ceil(cd) : 'GO!', W / 2, H / 2 - 40);
  }

  function drawGameOver() {
    ctx.fillStyle = 'rgba(2,6,23,0.78)';
    ctx.fillRect(0, 0, W, H);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#ef4444';
    ctx.font = 'bold 120px system-ui';
    ctx.fillText('GAME OVER', W / 2, 360);
    ctx.fillStyle = '#e2e8f0';
    ctx.font = 'bold 64px system-ui';
    ctx.fillText('SCORE  ' + st.sc, W / 2, 520);
    ctx.fillStyle = '#facc15';
    ctx.font = '44px system-ui';
    ctx.fillText('BEST  ' + st.best, W / 2, 600);
    ctx.fillStyle = '#94a3b8';
    ctx.font = '36px system-ui';
    ctx.fillText('Press START on your phone to ride again', W / 2, 700);
  }

  connect();
  requestAnimationFrame(frame);
})();
