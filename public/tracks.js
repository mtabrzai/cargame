'use strict';
// Track shapes and everything placed on them. Pure logic, deterministic per track so riders can learn them.
// s = metres along the road, d = metres right of the centre line, k = curvature (+ = right-hand bend).
(function (root) {
  const DS = 2, RUNOFF = 180, ROAD_HALF = 5.8, WALL = 7.6, LANES = [-3.7, 0, 3.7];
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

  function rng(seed) {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // hw/hl = half width/length of the hit box, top = height you must jump to clear it.
  // move: slide = side to side, car = drives along the road. slick = slides you instead of a crash.
  const KINDS = {
    rock: { hw: 1.1, hl: 0.9, top: 1.5 }, log: { hw: 1.9, hl: 0.5, top: 0.9 },
    boulder: { hw: 1.1, hl: 1.1, top: 2.2, move: 'slide', amp: 3.2, w: 1.1 },
    goat: { hw: 0.7, hl: 0.5, top: 1.3, move: 'slide', amp: 3.6, w: 0.75 },
    jeep: { hw: 1.05, hl: 2, top: 1.9, move: 'car' }, car: { hw: 1.0, hl: 2.1, top: 1.5, move: 'car' },
    barrier: { hw: 1.6, hl: 0.4, top: 1.1 }, cones: { hw: 1.3, hl: 0.4, top: 0.8 },
    drone: { hw: 0.8, hl: 0.6, top: 2, move: 'slide', amp: 3.8, w: 1.3 },
    puddle: { hw: 1.5, hl: 2, top: 0.1, slick: true }, sand: { hw: 1.8, hl: 2.6, top: 0.1, slick: true },
    tumbleweed: { hw: 0.8, hl: 0.8, top: 1.6, move: 'slide', amp: 4.4, w: 1 },
    barrels: { hw: 1.2, hl: 0.7, top: 1.3 }, camel: { hw: 0.9, hl: 1.0, top: 2.5, move: 'slide', amp: 3.2, w: 0.45 },
    crate: { hw: 1.0, hl: 0.9, top: 1.5 }, crab: { hw: 0.95, hl: 0.6, top: 0.9, move: 'slide', amp: 4, w: 0.85 },
    ball: { hw: 0.8, hl: 0.8, top: 1.9, move: 'slide', amp: 4, w: 1.05 }, tuktuk: { hw: 0.95, hl: 1.5, top: 1.9, move: 'car' },
    // helpful things
    coin: { hw: 0.9, hl: 1.1, top: 1.8, pick: true }, shield: { hw: 1.1, hl: 1.2, top: 2, pick: true },
    magnet: { hw: 1.1, hl: 1.2, top: 2, pick: true },
    boost: { hw: 1.4, hl: 2, top: 0.4, pad: true }, ramp: { hw: 1.7, hl: 1.6, top: 0.6, pad: true },
  };

  const DEFS = [
    { id: 'mountain', name: 'Mountain Road', tag: 'Tight curves, falling rocks', level: 3, seed: 11, L: 2800,
      k: [0.012, 0.027], turn: [0.5, 1.25], gap: [20, 60], parS: 94,
      y: (s, L) => 62 * Math.pow(Math.sin((Math.PI * s) / (L + RUNOFF)), 2) + 3 * Math.sin(s / 70),
      blocks: ['rock', 'log', 'rock'], movers: ['boulder', 'goat'], car: 'jeep', slick: null },
    { id: 'neon', name: 'Neon City', tag: 'Night traffic, wet streets', level: 2, seed: 27, L: 3000,
      k: [0.009, 0.021], turn: [0.5, 1.2], gap: [40, 90], parS: 99,
      y: (s) => 3 + 3 * Math.sin(s / 95) + 2 * Math.sin(s / 41),
      blocks: ['barrier', 'cones', 'barrier'], movers: ['drone'], car: 'car', slick: 'puddle', cars: 0.5 },
    { id: 'desert', name: 'Desert Canyon', tag: 'Fast sweeping bends', level: 1, seed: 5, L: 3300,
      k: [0.005, 0.013], turn: [0.45, 1.0], gap: [40, 110], parS: 108,
      y: (s) => 10 + 7 * Math.sin(s / 130) + 2.5 * Math.sin(s / 48),
      blocks: ['rock', 'barrels'], movers: ['tumbleweed', 'camel'], car: 'jeep', slick: 'sand' },
    { id: 'coast', name: 'Tropical Coast', tag: 'Sea bridges, giant crabs', level: 2, seed: 42, L: 3000,
      k: [0.008, 0.02], turn: [0.5, 1.15], gap: [30, 80], parS: 99,
      y: (s) => 9 + 4 * Math.sin(s / 110) + 1.6 * Math.sin(s / 45), bridges: [[620, 860], [1580, 1840]],
      blocks: ['crate', 'barrels', 'crate'], movers: ['crab', 'ball'], car: 'tuktuk', slick: 'puddle' },
  ];

  function curvature(def, n) {
    const r = rng(def.seed), raw = new Float32Array(n);
    let i = 45, heading = 0, last = r() < 0.5 ? 1 : -1;      // 90 m straight start
    const end = Math.floor((def.L - 90) / DS);                // straight run to the finish
    while (i < end) {
      let dir = r() < 0.78 ? -last : last;
      const angle = def.turn[0] + r() * (def.turn[1] - def.turn[0]);
      if (Math.abs(heading + dir * angle) > 1.15) dir = -Math.sign(heading); // never double back over itself
      const k = def.k[0] + r() * (def.k[1] - def.k[0]);
      const len = Math.round(angle / k / DS);
      for (let j = 0; j < len && i < end; j++, i++) { raw[i] = dir * k; heading += dir * k * DS; }
      last = dir;
      i += Math.round((def.gap[0] + r() * (def.gap[1] - def.gap[0])) / DS);
    }
    const out = new Float32Array(n), R = 8;                   // ease in and out of every bend
    for (let a = 0; a < n; a++) {
      let sum = 0;
      for (let b = -R; b <= R; b++) sum += raw[clamp(a + b, 0, n - 1)];
      out[a] = sum / (2 * R + 1);
    }
    return out;
  }

  function placeItems(def, track) {
    const r = rng(def.seed * 7919 + 3), items = [];
    const pick = (a) => a[Math.floor(r() * a.length)];
    const add = (kind, s, d, extra) => items.push(Object.assign({ kind, s, d, h: 0, ph: r() * 6.28 }, extra));
    const coins = (s, lane, n, to) => {
      for (let i = 0; i < n; i++) {
        const t = n > 1 ? i / (n - 1) : 0, e = t * t * (3 - 2 * t);
        add('coin', s + i * 7, LANES[lane] + (LANES[to] - LANES[lane]) * e);
      }
    };
    let s = 130, sincePower = 0, n = 0, power = 0;
    const end = def.L - 90;
    while (s < end) {
      const roll = r(), lane = Math.floor(r() * 3), other = (lane + 1 + Math.floor(r() * 2)) % 3;
      n++;
      const hard = clamp((s / def.L) * 1.3, 0, 1);            // gets busier towards the finish
      if (sincePower > 420) {
        add(power++ % 2 ? 'magnet' : 'shield', s, LANES[lane]);
        sincePower = 0; s += 30; sincePower += 30; continue;
      }
      const s0 = s;
      if (n % 9 === 5) {                                       // jump with coins in the air
        add('ramp', s, LANES[lane]);
        for (let i = 0; i < 5; i++) { const t = i / 4; add('coin', s + 9 + i * 7, LANES[lane], { h: 0.8 + 6.4 * t * (1 - t) }); }
        s += 72;
      } else if (n % 9 === 0) {
        add('boost', s, LANES[lane]); coins(s + 14, lane, 5, lane); s += 62;
      } else if (roll < (def.cars || 0.25)) {                  // traffic, with clear road after it to drive into
        add(def.car, s + 20, LANES[lane], { v: 8 + r() * 3 });
        if (r() < hard * 0.7) add(def.car, s + 58, LANES[other], { v: 8 + r() * 3 });
        coins(s + 8, other, 4, other);
        s += 125;
      } else if (roll < (def.cars || 0.25) + 0.22) {
        add(pick(def.movers), s, 0);
        s += 44 - hard * 8;
      } else if (def.slick && roll > 0.92) {
        add(def.slick, s, LANES[lane]); coins(s, other, 3, other); s += 34;
      } else {                                                 // blocks; one lane is always open
        const open = Math.floor(r() * 3);
        const lanes = [0, 1, 2].filter((l) => l !== open);
        if (r() < 0.35 + hard * 0.45) lanes.forEach((l) => add(pick(def.blocks), s, LANES[l]));
        else add(pick(def.blocks), s, LANES[pick(lanes)]);
        coins(s - 7, open, 3, open);
        s += 46 - hard * 10;
      }
      sincePower += s - s0;
    }
    items.sort((a, b) => a.s - b.s);
    items.forEach((it, i) => { it.id = i; });
    track.items = items;
    track.coinTotal = items.filter((i) => i.kind === 'coin').length;
  }

  function build(index) {
    const def = DEFS[index], total = def.L + RUNOFF, n = Math.floor(total / DS) + 1;
    const T = { index, def, id: def.id, name: def.name, L: def.L, total, n, DS, ROAD_HALF, WALL };
    const K = curvature(def, n), X = new Float32Array(n), Y = new Float32Array(n), Z = new Float32Array(n), H = new Float32Array(n);
    let x = 0, z = 0, h = 0;
    for (let i = 0; i < n; i++) {
      X[i] = x; Z[i] = z; H[i] = h; Y[i] = def.y(i * DS, def.L);
      h += K[i] * DS; x += Math.sin(h) * DS; z -= Math.cos(h) * DS;
    }
    Object.assign(T, { X, Y, Z, H, K });
    const lerp = (A, s) => {
      const f = clamp(s / DS, 0, n - 1.001), i = Math.floor(f);
      return A[i] + (A[i + 1] - A[i]) * (f - i);
    };
    T.curv = (s) => lerp(K, s);
    T.heading = (s) => lerp(H, s);
    T.slope = (s) => (lerp(Y, s + 2) - lerp(Y, s - 2)) / 4;
    T.bank = (s) => clamp(lerp(K, s) * 5, -0.11, 0.11);
    T.place = (s, d, up, out) => {
      const hd = lerp(H, s), o = out || {};
      o.x = lerp(X, s) + Math.cos(hd) * d;
      o.z = lerp(Z, s) + Math.sin(hd) * d;
      o.y = lerp(Y, s) + (up || 0) - clamp(d, -9, 9) * T.bank(s);
      o.h = hd;
      return o;
    };
    T.onBridge = (s) => (def.bridges || []).some((b) => s > b[0] && s < b[1]);
    placeItems(def, T);
    return T;
  }

  const api = { DEFS, KINDS, LANES, ROAD_HALF, WALL, rng, build };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.BRTracks = api;
})(typeof self !== 'undefined' ? self : this);
