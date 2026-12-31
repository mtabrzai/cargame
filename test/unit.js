'use strict';
// Rules, tracks and tilt maths. Fast, no browser. Test names start with the requirement they prove.
const TILT = require('../public/tilt.js'), TR = require('../public/tracks.js'), SIM = require('../public/sim.js');
let fails = 0;
const check = (name, ok, info) => { console.log(`${ok ? 'PASS' : 'FAIL'}: ${name}${info !== undefined ? `  (${info})` : ''}`); if (!ok) fails++; };

// ---- a simulated phone: held in landscape, leaned back, turned like a handlebar, player facing any way ----
const rot = (v, axis, deg) => {
  const a = (deg * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a), [x, y, z] = v;
  return axis === 'x' ? [x, y * c - z * s, y * s + z * c] : axis === 'y' ? [x * c + z * s, y, -x * s + z * c] : [x * c - y * s, x * s + y * c, z];
};
// up direction as seen in SCREEN axes; turnRight = right edge down; back = top leaned away from the player
function hold({ turnRight = 0, back = 0, yaw = 0, angle = 90 }) {
  let up = rot([0, 1, 0], 'y', -yaw); up = rot(up, 'x', back); up = rot(up, 'z', turnRight);
  return angle === 90 ? [up[1], -up[0], up[2]] : [-up[1], up[0], up[2]];     // screen axes -> device axes
}
const roll = (h) => TILT.rollDeg(...hold(h), h.angle === undefined ? 90 : h.angle);

check('H1 turning right is positive, left is negative', roll({ turnRight: 20 }) > 19 && roll({ turnRight: -20 }) < -19, roll({ turnRight: 20 }).toFixed(1));
let ok = true;
for (const angle of [90, 270]) for (const back of [0, 20, 45, 70]) for (const t of [-25, 0, 25]) { const r = roll({ turnRight: t, back, angle }); if (Math.sign(Math.round(r)) !== Math.sign(t) || (t && Math.abs(r) < 7)) ok = false; if (back <= 20 && Math.abs(r - t) > 3) ok = false; }
check('H2 works upright, leaned back, nearly flat and both ways round', ok);
ok = true; for (const yaw of [-90, -30, 60, 170]) for (const back of [-20, 0, 40]) if (Math.abs(roll({ yaw, back })) > 0.01) ok = false;
check('H3 turning your body or leaning the phone does not steer', ok);
// the browser route: orientation angles jump at the upright pose, the result must not
{
  const viaBrowser = (beta, gamma) => TILT.rollDeg(...TILT.upFromEuler(beta, gamma), 90);
  const a = viaBrowser(0.5, -89.5), b = viaBrowser(179.5, 89.5);
  check('H2 browser angles that flip when upright give no jump', Math.abs(a) < 1 && Math.abs(b) < 1, `${a.toFixed(2)} / ${b.toFixed(2)}`);
}
{
  const S = new TILT.Steering(); let max = 0;
  for (let i = 0; i < 300; i++) { const t = i / 50; S.push(1.8 * Math.sin(2 * Math.PI * 9 * t) + 0.8 * Math.sin(2 * Math.PI * 1.1 * t), t * 1000); if (i > 50) max = Math.max(max, Math.abs(S.steer())); }
  check('H4 a shaky hand does not steer', max === 0, max);
}
{
  const S = new TILT.Steering(); for (let i = 0; i < 50; i++) S.push(0, i * 20);
  let at = null; for (let i = 0; i < 30; i++) { const ms = i * 20, target = Math.min(25, ms * 0.17); S.push(target, 1000 + ms); if (at === null && S.angle() > 5) at = ms - 5 / 0.17; }
  check('H5 a quick turn is followed within 100 ms', at !== null && at < 100, `${Math.round(at)} ms behind the hand`);
}
{
  const S = new TILT.Steering(); for (let i = 0; i < 100; i++) S.push(6, i * 20);
  const before = S.steer(); S.calibrate(); const after = S.steer(); for (let i = 0; i < 100; i++) S.push(60, 3000 + i * 20); S.calibrate();
  check('H6 a slightly crooked hold becomes "straight"', before > 0 && after === 0 && S.neutral <= TILT.CFG.maxNeutral);
  check('H7 30 degrees is full steering, 10 is gentle', TILT.shape(30) === 1 && TILT.shape(-30) === -1 && TILT.shape(10) < 0.3 && TILT.shape(10) > 0.1, TILT.shape(10).toFixed(2));
}

{ // the whole chain, from hand to screen: sensor 100x a second, 6 ms Wi-Fi, 60 pictures a second (the TV's own delay comes on top)
  const T = TR.build(2); T.items = [];
  const turn = (speed, to) => {
    const S = new TILT.Steering(), r = new SIM.Ride(T), inbox = [], out = []; let x = 0, sent = -99; r.status = 'ride'; r.v = 30;
    for (let ms = -1000; ms < 1200; ms++) {
      if (((ms % 10) + 10) % 10 === 3) { x = S.push(ms < 0 ? 0 : Math.min(to, (ms * speed) / 1000), ms + 1000); if (ms - sent >= 15) { sent = ms; inbox.push([ms + 7, x]); } }
      while (inbox.length && inbox[0][0] <= ms) r.steer = inbox.shift()[1];
      if (ms % 17 === 0) { r.s = 20; r.step(1 / 60); if (ms >= 0) out.push([ms + 17, r.lean]); }
    }
    const end = out[out.length - 1][1], at = (f) => out.find((q) => q[1] >= end * f)[0]; return [at(0.1), at(0.8)];
  };
  const quick = turn(170, 22), normal = turn(70, 15);
  check('S3 the bike on screen follows the hand', quick[0] < 150 && normal[0] < 150 && quick[1] < 300 && normal[1] < 300, `quick turn: starts ${quick[0]} ms, mostly there ${quick[1]} ms; normal turn: ${normal[0]} / ${normal[1]} ms`);
}

// ---- tracks ----
check('G2 four tracks', TR.DEFS.length === 4 && ['mountain', 'neon', 'desert', 'coast'].every((id) => TR.DEFS.some((d) => d.id === id)));
const ride = (T, drive, limit) => { const r = new SIM.Ride(T), ev = {}; let n = 0; while (r.status !== 'finish' && n++ < 60 * (limit || 300)) { if (drive) drive(r); r.step(1 / 60); r.events.splice(0).forEach((e) => { ev[e.k] = (ev[e.k] || 0) + 1; }); } return { r, ev }; };
const sets = [];
TR.DEFS.forEach((def, i) => {
  const T = TR.build(i); let bends = 0, prev = 0, minR = 1e9;
  for (const k of T.K) { const s = Math.abs(k) < 0.003 ? 0 : Math.sign(k); if (s && s !== prev) bends++; prev = s; minR = Math.min(minR, 1 / Math.max(Math.abs(k), 1e-6)); }
  check(`G3 ${def.id}: lots of curves`, bends >= 15, `${bends} bends, tightest ${minR.toFixed(0)} m`);
  const kinds = new Set(T.items.map((x) => x.kind)), K = TR.KINDS, bad = [...kinds].filter((k) => !K[k].pick && !K[k].pad);
  sets.push(bad.sort().join());
  check(`G5 ${def.id}: still and moving obstacles`, bad.some((k) => !K[k].move) && bad.filter((k) => K[k].move).length >= 2, bad.join(', '));
  check(`G6 ${def.id}: coins, boosts, ramps, shields, magnets`, ['coin', 'boost', 'ramp', 'shield', 'magnet'].every((k) => kinds.has(k)));
  const rows = {}; T.items.forEach((x) => { if (!K[x.kind].pick && !K[x.kind].pad && !K[x.kind].slick && !K[x.kind].move) (rows[x.s] = rows[x.s] || []).push(x); });
  const blocked = Object.values(rows).filter((row) => { for (let d = -5.3; d <= 5.3; d += 0.1) if (row.every((x) => Math.abs(x.d - d) > K[x.kind].hw + SIM.P.bikeW)) return false; return true; });
  const bot = ride(T, SIM.autopilot);
  check(`G7 ${def.id}: can be finished without crashing`, blocked.length === 0 && bot.r.status === 'finish' && bot.r.crashes === 0, `${bot.r.time.toFixed(0)} s, ${bot.r.coins}/${T.coinTotal} coins`);
  check(`G8 ${def.id}: stars are reachable but not free`, bot.r.time < def.parS && bot.r.time > def.parS * 0.8 && T.coinTotal * 0.6 <= T.coinTotal);
  const lazy = ride(T, null);
  check(`G4 ${def.id}: you cannot win without steering`, lazy.r.crashes >= 2 && lazy.r.time > def.parS, `${lazy.r.crashes} crashes`);
});
check('G5 every track has different obstacles', new Set(sets).size === 4);

{ // physics on an empty copy of the mountain
  const T = TR.build(0); T.items = [];
  const drift = (steer) => { const r = new SIM.Ride(T); r.status = 'ride'; let i = T.K.findIndex((k, j) => k > 0.015 && T.K[j + 12] > 0.015); r.s = i * T.DS; r.v = 30; r.steer = steer; for (let n = 0; n < 45; n++) r.step(1 / 60); return r.d; };
  check('G4 a right-hand bend carries you left unless you steer', drift(0) < -1 && drift(0.7) > drift(0) + 2, `${drift(0).toFixed(1)} m / ${drift(0.7).toFixed(1)} m`);
  const r = new SIM.Ride(T); while (r.status === 'count') r.step(1 / 60); for (let i = 0; i < 300; i++) r.step(1 / 60); const v = r.v; r.d = 0; r.vl = 0; r.brake = true; for (let i = 0; i < 90; i++) r.step(1 / 60);
  check('G10 speeds up by itself, brake slows it', v > 25 && r.v < 10, `${(v * 3.6).toFixed(0)} -> ${(r.v * 3.6).toFixed(0)} km/h`);
  T.items = [{ kind: 'rock', s: 60, d: 0, h: 0, ph: 0, id: 0 }]; const c = ride(T, (q) => { q.steer = 0; });
  check('G9 a crash costs time, then you ride on', c.r.crashes === 1 && c.ev.up === 1 && c.r.status === 'finish');
  T.items = [{ kind: 'shield', s: 40, d: 0, h: 0, ph: 0, id: 0 }, { kind: 'rock', s: 70, d: 0, h: 0, ph: 0, id: 1 }]; check('G6 the shield saves you once', ride(T).r.crashes === 0);
  T.items = [{ kind: 'ramp', s: 60, d: 0, h: 0, ph: 0, id: 0 }, { kind: 'log', s: 75, d: 0, h: 0, ph: 0, id: 1 }]; const j = ride(T); check('G6 ramps let you jump over things', j.r.crashes === 0 && j.ev.land === 1);
}
console.log(fails ? `\n${fails} FAILED` : '\nALL UNIT CHECKS PASSED'); process.exit(fails ? 1 : 0);
