'use strict';
// The 3D world: low-poly, everything built from code so it works offline on the TV.
// Static scenery is merged into chunks along the road to keep draw calls low on a Fire TV Stick.
(function () {
  const THREE = window.THREE, TR = window.BRTracks;
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
  const CHUNK = 150;

  const THEMES = {
    mountain: { top: 0x2f6fb5, mid: 0x8fc1e6, low: 0xf6dfc4, fog: 0xc9d8e2, near: 70, far: 430, sun: 0xfff0cf, sunI: 2.5, amb: 0xbcd8ff, gnd: 0x54603f, ambI: 1.5,
      ground: [0x5d7d3e, 0x7a8f4a, 0x80786a], plane: 0x6b8550, road: '#4a4d52', edge: '#f4f1e6', ridge: [0x7f9bb5, 0xa7bccd], sunPos: [-0.5, 0.45, -0.75] },
    neon: { top: 0x05030f, mid: 0x1b0f3d, low: 0x6b1f6e, fog: 0x1d0f38, near: 50, far: 380, sun: 0xc9ccff, sunI: 1.7, amb: 0xb9b2ff, gnd: 0x6a3a8a, ambI: 2.6,
      ground: [0x221e36, 0x27223f, 0x2c2748], plane: 0x1a1730, road: '#34344a', edge: '#29e7ff', ridge: [0x22124a, 0x301a5e], sunPos: [0.4, 0.6, -0.6] },
    desert: { top: 0x3c7fc0, mid: 0xf2c48a, low: 0xffdca6, fog: 0xf0c795, near: 90, far: 500, sun: 0xffe2b0, sunI: 2.8, amb: 0xffe3c2, gnd: 0xa8622f, ambI: 1.3,
      ground: [0xd39a55, 0xe0ac66, 0xc07f45], plane: 0xd6a05c, road: '#5a504a', edge: '#ffe9b8', ridge: [0xb8693f, 0xcf8a57], sunPos: [0.6, 0.35, -0.7] },
    coast: { top: 0x1779d1, mid: 0x7fd0f2, low: 0xe6f7f3, fog: 0xc7ebf3, near: 90, far: 520, sun: 0xfff6dc, sunI: 2.7, amb: 0xd2f1ff, gnd: 0x6f8f4a, ambI: 1.5,
      ground: [0xf0dba0, 0x7db54c, 0x5f9d42], plane: 0x1fa8bf, road: '#54575c', edge: '#ffffff', ridge: [0x6fb3b0, 0x9ad0cc], sunPos: [-0.55, 0.6, -0.55] },
  };

  // ---------- small mesh builder: merges coloured primitives ----------
  const tmpC = new THREE.Color(), M = new THREE.Matrix4(), Q = new THREE.Quaternion(), E = new THREE.Euler(), V = new THREE.Vector3(), S3 = new THREE.Vector3();
  class Builder {
    constructor() { this.p = []; this.n = []; this.c = []; }
    add(geo, color, x, y, z, rx, ry, rz, sx, sy, sz) {
      const g = geo.index ? geo.toNonIndexed() : geo.clone();
      Q.setFromEuler(E.set(rx || 0, ry || 0, rz || 0));
      S3.set(sx === undefined ? 1 : sx, sy === undefined ? (sx === undefined ? 1 : sx) : sy, sz === undefined ? (sx === undefined ? 1 : sx) : sz);
      g.applyMatrix4(M.compose(V.set(x || 0, y || 0, z || 0), Q, S3));
      g.computeVertexNormals();
      tmpC.set(color);
      const P = g.attributes.position.array, N = g.attributes.normal.array;
      for (let i = 0; i < P.length; i += 3) {
        this.p.push(P[i], P[i + 1], P[i + 2]); this.n.push(N[i], N[i + 1], N[i + 2]); this.c.push(tmpC.r, tmpC.g, tmpC.b);
      }
      g.dispose();
      return this;
    }
    box(c, w, h, d, x, y, z, rx, ry, rz) { return this.add(new THREE.BoxGeometry(w, h, d), c, x, y, z, rx, ry, rz); }
    cyl(c, r1, r2, h, seg, x, y, z, rx, ry, rz) { return this.add(new THREE.CylinderGeometry(r1, r2, h, seg), c, x, y, z, rx, ry, rz); }
    ball(c, r, x, y, z, sx, sy, sz, det) { return this.add(new THREE.IcosahedronGeometry(r, det === undefined ? 1 : det), c, x, y, z, 0, 0, 0, sx, sy, sz); }
    tri(a, b, c, col) {
      const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
      let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l;
      tmpC.set(col);
      for (const q of [a, b, c]) { this.p.push(q[0], q[1], q[2]); this.n.push(nx, ny, nz); this.c.push(tmpC.r, tmpC.g, tmpC.b); }
    }
    // copy another builder with position / turn / size
    stamp(o, x, y, z, ry, s, sy, shade) {
      const c = Math.cos(ry || 0), n = Math.sin(ry || 0), k = s || 1, ky = sy || k, sh = shade || 1;
      for (let i = 0; i < o.p.length; i += 3) {
        const a = o.p[i] * k, b = o.p[i + 2] * k;
        this.p.push(x + a * c + b * n, y + o.p[i + 1] * ky, z - a * n + b * c);
        this.n.push(o.n[i] * c + o.n[i + 2] * n, o.n[i + 1], -o.n[i] * n + o.n[i + 2] * c);
        this.c.push(o.c[i] * sh, o.c[i + 1] * sh, o.c[i + 2] * sh);
      }
    }
    geo() {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
      g.setAttribute('normal', new THREE.Float32BufferAttribute(this.n, 3));
      g.setAttribute('color', new THREE.Float32BufferAttribute(this.c, 3));
      return g;
    }
    get empty() { return this.p.length === 0; }
  }
  const pair = (f) => { const a = new Builder(), b = new Builder(); f(a, b); return { lit: a, glow: b }; };
  const TAU = Math.PI * 2;

  // ---------- things on the road (front faces the rider, +z) ----------
  function wheels(l, w, z, r) { for (const x of [-w, w]) for (const q of [-z, z]) l.cyl(0x15161a, r, r, 0.3, 10, x, r, q, 0, 0, Math.PI / 2); }
  const cow = (l, c) => { // four-legged animal base facing +x
    for (const x of [-0.45, 0.45]) for (const z of [-0.18, 0.18]) l.box(c, 0.13, 0.7, 0.13, x, 0.35, z);
  };
  const MODELS = {
    rock: (l) => { l.ball(0x7d7468, 1, 0, 0.6, 0, 1.15, 0.85, 0.95, 0).ball(0x958b7d, 0.55, 0.75, 0.35, 0.3, 1, 1, 1, 0).ball(0x6b6358, 0.45, -0.85, 0.3, 0.25, 1, 1, 1, 0); },
    boulder: (l) => { l.ball(0x8c7f70, 1.15, 0, 0, 0, 1, 1, 1, 1).ball(0x6e6457, 0.6, 0.65, 0.5, 0.4, 1, 1, 1, 0).ball(0xa39787, 0.5, -0.6, -0.4, 0.6, 1, 1, 1, 0); },
    log: (l) => { l.cyl(0x7a4f2c, 0.42, 0.46, 3.7, 9, 0, 0.44, 0, 0, 0, Math.PI / 2).cyl(0xd9b27c, 0.36, 0.36, 3.76, 9, 0, 0.44, 0, 0, 0, Math.PI / 2).box(0x5f7f35, 1, 0.2, 0.5, 0.5, 0.86, 0).cyl(0x6b4425, 0.1, 0.14, 0.7, 5, -0.9, 0.95, 0.1, 0.3, 0, 0.4); },
    goat: (l) => { cow(l, 0xe8e2d5); l.box(0xf5f0e6, 1.2, 0.6, 0.5, 0, 0.95, 0).box(0xf5f0e6, 0.45, 0.4, 0.32, 0.8, 1.35, 0).box(0xd9cfbd, 0.12, 0.3, 0.1, 0.95, 1.05, 0).cyl(0x4b4036, 0.03, 0.08, 0.5, 5, 0.65, 1.72, 0.12, 0, 0, 0.5).cyl(0x4b4036, 0.03, 0.08, 0.5, 5, 0.65, 1.72, -0.12, 0, 0, 0.5); },
    jeep: (l, g) => { wheels(l, 0.9, 1.2, 0.45); l.box(0xd6542b, 1.9, 0.75, 3.9, 0, 0.95, 0).box(0x2a2f36, 1.6, 0.7, 1.9, 0, 1.6, -0.2).box(0xf2ede2, 1.7, 0.1, 2, 0, 1.98, -0.2).cyl(0x15161a, 0.38, 0.38, 0.25, 10, 0, 1.05, 2.05, Math.PI / 2); g.box(0xff2a1a, 0.3, 0.22, 0.06, -0.75, 1.05, 1.98).box(0xff2a1a, 0.3, 0.22, 0.06, 0.75, 1.05, 1.98); },
    car: (l, g) => { wheels(l, 0.85, 1.3, 0.36); l.box(0x3f6cff, 1.85, 0.55, 4.1, 0, 0.72, 0).box(0x10131f, 1.55, 0.5, 2, 0, 1.2, -0.1).box(0x3f6cff, 1.5, 0.08, 1.7, 0, 1.48, -0.1); g.box(0xff1f4b, 1.7, 0.12, 0.06, 0, 0.85, 2.07).box(0x29e7ff, 1.7, 0.05, 3.6, 0, 0.3, 0); },
    barrier: (l, g) => { l.box(0xf4f4f0, 3.1, 0.35, 0.16, 0, 0.95, 0).box(0xf4f4f0, 3.1, 0.3, 0.16, 0, 0.45, 0); for (let i = -2; i < 3; i++) g.box(0xff5a1f, 0.32, 0.36, 0.18, i * 0.62, 0.95, 0, 0, 0, 0.5); for (const x of [-1.3, 1.3]) { l.box(0x30323a, 0.14, 1.2, 0.5, x, 0.6, 0); g.ball(0xffc21a, 0.17, x, 1.32, 0, 1, 1, 1, 0); } },
    cones: (l, g) => { for (const x of [-0.95, 0, 0.95]) { l.box(0x24262c, 0.6, 0.08, 0.6, x, 0.04, 0).cyl(0xff6a1a, 0.06, 0.24, 0.8, 9, x, 0.48, 0); g.cyl(0xffffff, 0.13, 0.17, 0.16, 9, x, 0.52, 0); } },
    drone: (l, g) => { l.box(0x2b2f3c, 0.9, 0.3, 0.7, 0, 1.2, 0); for (const x of [-0.7, 0.7]) for (const z of [-0.45, 0.45]) { l.box(0x444a5c, 0.5, 0.06, 0.08, x * 0.7, 1.28, z * 0.8); g.cyl(0x9affea, 0.34, 0.34, 0.03, 10, x, 1.38, z); } g.ball(0xff2f6d, 0.16, 0, 1.2, 0.4, 1, 1, 1, 1).cyl(0xff2f6d, 0.02, 0.3, 1.05, 8, 0, 0.55, 0); },
    puddle: (l, g) => { g.cyl(0x6fd0ff, 1.5, 1.5, 0.03, 14, 0, 0.05, 0, 0, 0, 0).cyl(0xc9f1ff, 0.6, 0.6, 0.03, 10, 0.5, 0.065, 0.4); },
    sand: (l) => { l.ball(0xf0c67c, 1.8, 0, 0, 0, 1, 0.09, 1.4, 1).ball(0xfadba0, 1, 0.4, 0.06, 0.4, 1, 0.1, 1.3, 1); },
    tumbleweed: (l) => { for (let i = 0; i < 9; i++) l.add(new THREE.TorusGeometry(0.72 + (i % 3) * 0.05, 0.045, 3, 9), i % 2 ? 0x8a6231 : 0xb5884a, 0, 0, 0, i * 0.7, i * 1.3, i * 0.4); },
    barrels: (l) => { [[-0.6, 0xd2402b], [0.6, 0x2f7fb8]].forEach(([x, c]) => { l.cyl(c, 0.52, 0.52, 1.25, 11, x, 0.63, 0).cyl(0xf3efe2, 0.535, 0.535, 0.22, 11, x, 0.66, 0); }); },
    camel: (l) => { for (const x of [-0.7, 0.7]) for (const z of [-0.25, 0.25]) l.box(0xb07b43, 0.17, 1.25, 0.17, x, 0.62, z); l.box(0xc88f52, 1.9, 0.75, 0.7, 0, 1.5, 0).ball(0xc88f52, 0.45, -0.3, 2, 0, 1, 1, 0.8, 0).box(0xd1322f, 0.8, 0.5, 0.78, 0.35, 1.7, 0).box(0xc88f52, 0.25, 1.05, 0.25, 1.1, 2.05, 0, 0, 0, -0.35).box(0xd6a066, 0.6, 0.32, 0.3, 1.45, 2.6, 0); },
    crate: (l) => { l.box(0xb98246, 1.5, 1.1, 1.3, 0, 0.55, 0).box(0x8a5a2b, 1.56, 0.14, 1.36, 0, 0.12, 0).box(0x8a5a2b, 1.56, 0.14, 1.36, 0, 1.0, 0); for (let i = 0; i < 6; i++) l.ball([0xff7f27, 0xffc42e, 0x7cc142][i % 3], 0.24, -0.5 + (i % 3) * 0.5, 1.22, i < 3 ? -0.25 : 0.3, 1, 1, 1, 0); },
    crab: (l, g) => { l.ball(0xe8452c, 0.62, 0, 0.55, 0, 1.25, 0.65, 0.9, 1); for (const s of [-1, 1]) { for (let i = 0; i < 3; i++) l.box(0xc93620, 0.5, 0.1, 0.1, s * 0.85, 0.35, -0.3 + i * 0.3, 0, 0, s * -0.6); l.box(0xe8452c, 0.45, 0.13, 0.13, s * 0.8, 0.62, 0.5, 0, s * -0.7, 0).ball(0xf2603f, 0.3, s * 0.95, 0.8, 0.78, 1, 1.2, 0.7, 0).cyl(0xe8452c, 0.04, 0.05, 0.35, 5, s * 0.22, 1.05, 0.25); g.ball(0xffffff, 0.12, s * 0.22, 1.25, 0.28, 1, 1, 1, 1); l.ball(0x111111, 0.06, s * 0.22, 1.26, 0.38, 1, 1, 1, 0); } },
    ball: (l) => { const g = new THREE.SphereGeometry(0.82, 12, 8); const n = g.toNonIndexed(), P = n.attributes.position.array, C = [0xff4d4d, 0xffffff, 0x2f9bff, 0xffffff, 0xffd12e, 0xffffff]; for (let i = 0; i < P.length; i += 9) { const mx = (P[i] + P[i + 3] + P[i + 6]) / 3, mz = (P[i + 2] + P[i + 5] + P[i + 8]) / 3; const a = Math.floor(((Math.atan2(mz, mx) + Math.PI) / TAU) * 6) % 6; l.tri([P[i], P[i + 1], P[i + 2]], [P[i + 3], P[i + 4], P[i + 5]], [P[i + 6], P[i + 7], P[i + 8]], C[a]); } },
    tuktuk: (l, g) => { wheels(l, 0.75, 0.9, 0.34); l.box(0xffc21f, 1.7, 0.8, 2.8, 0, 0.85, 0).box(0x1f9e8f, 1.8, 0.16, 2.9, 0, 1.95, -0.1).box(0x1f9e8f, 1.5, 0.55, 0.1, 0, 1.55, 1.2); for (const x of [-0.78, 0.78]) l.box(0x2a2a2a, 0.08, 0.8, 0.08, x, 1.55, -1.1); g.box(0xff2a1a, 0.25, 0.2, 0.06, -0.6, 0.95, 1.43).box(0xff2a1a, 0.25, 0.2, 0.06, 0.6, 0.95, 1.43); },
    coin: (l, g) => { l.cyl(0xffc21a, 0.55, 0.55, 0.14, 16, 0, 0, 0, Math.PI / 2); g.cyl(0xffe884, 0.36, 0.36, 0.18, 12, 0, 0, 0, Math.PI / 2); },
    shield: (l, g) => { g.add(new THREE.OctahedronGeometry(0.75), 0x36d6ff, 0, 0, 0, 0, 0, 0, 0.8, 1.1, 0.5).add(new THREE.TorusGeometry(1, 0.07, 6, 20), 0xffffff, 0, 0, 0); },
    magnet: (l, g) => { g.add(new THREE.TorusGeometry(0.6, 0.22, 7, 12, Math.PI), 0xff3355, 0, 0.1, 0).box(0xff3355, 0.42, 0.45, 0.42, -0.6, -0.1, 0).box(0xff3355, 0.42, 0.45, 0.42, 0.6, -0.1, 0).box(0xffffff, 0.44, 0.25, 0.44, -0.6, -0.45, 0).box(0xffffff, 0.44, 0.25, 0.44, 0.6, -0.45, 0); },
    boost: (l, g) => { l.box(0x1c2233, 2.8, 0.06, 4, 0, 0.05, 0); for (let i = 0; i < 3; i++) for (const s of [-1, 1]) g.box(i === 1 ? 0xffffff : 0x3dffa2, 1.4, 0.05, 0.42, s * 0.52, 0.1, 1.2 - i * 1.15, 0, s * -0.65, 0); },
    ramp: (l, g) => { const A = [-1.7, 0, 1.6], B = [1.7, 0, 1.6], C = [1.7, 1.1, -1.6], D = [-1.7, 1.1, -1.6], a = [-1.7, 0, -1.6], b = [1.7, 0, -1.6]; l.tri(A, B, C, 0xf08a24); l.tri(A, C, D, 0xf08a24); l.tri(B, b, C, 0x9c4f12); l.tri(A, D, a, 0x9c4f12); l.tri(D, C, b, 0x7a3d0e); l.tri(D, b, a, 0x7a3d0e); for (let i = 0; i < 2; i++) for (const s of [-1, 1]) g.box(0xffffff, 1.1, 0.04, 0.3, s * 0.42, 0.42 + i * 0.36, 0.45 - i * 1.05, 0.33, s * -0.6, 0); },
  };
  const SPIN = { coin: 3, shield: 1.6, magnet: 1.6 }, FLOAT = { coin: 1, shield: 1.3, magnet: 1.3 };

  // ---------- scenery ----------
  const SCENERY = {
    pine: (l) => { l.cyl(0x5b3d25, 0.18, 0.28, 1.6, 5, 0, 0.8, 0).cyl(0x2f5d34, 0, 1.9, 2.8, 7, 0, 2.6, 0).cyl(0x376b3a, 0, 1.5, 2.4, 7, 0, 4.1, 0, 0, 0.4).cyl(0x417a42, 0, 1.0, 2, 7, 0, 5.5, 0, 0, 0.9); },
    snowpine: (l) => { l.cyl(0x5b3d25, 0.18, 0.28, 1.6, 5, 0, 0.8, 0).cyl(0x2f5d45, 0, 1.9, 2.8, 7, 0, 2.6, 0).cyl(0xdfeaf0, 0, 1.45, 2.2, 7, 0, 4.2, 0, 0, 0.4).cyl(0xf6fbff, 0, 0.95, 1.9, 7, 0, 5.5, 0, 0, 0.9); },
    stone: (l) => { l.ball(0x857c70, 1, 0, 0.35, 0, 1.3, 0.9, 1, 0); },
    flowers: (l) => { l.ball(0x5f9440, 0.6, 0, 0.2, 0, 1.4, 0.6, 1, 0); for (let i = 0; i < 5; i++) l.ball([0xffd447, 0xff6f91, 0xffffff][i % 3], 0.13, Math.cos(i * 1.3) * 0.6, 0.6, Math.sin(i * 1.3) * 0.5, 1, 1, 1, 0); },
    cabin: (l, g) => { l.box(0x8a5a35, 6, 3.4, 5, 0, 1.7, 0); l.cyl(0x7c2f26, 0, 5.2, 2.6, 4, 0, 4.7, 0, 0, Math.PI / 4).box(0x6b6b6b, 0.8, 2, 0.8, 1.6, 5.2, 0.6); for (const x of [-1.6, 1.6]) for (const z of [-2.53, 2.53]) g.box(0xffd98a, 1.1, 1.1, 0.05, x, 1.9, z); },
    cactus: (l) => { const c = 0x4f8a43; l.cyl(c, 0.4, 0.45, 4, 7, 0, 2, 0).cyl(c, 0.27, 0.27, 1.2, 6, 0.75, 2, 0, 0, 0, Math.PI / 2).cyl(c, 0.27, 0.27, 1.5, 6, 1.25, 2.7, 0).cyl(c, 0.25, 0.25, 1, 6, -0.65, 1.5, 0, 0, 0, Math.PI / 2).cyl(c, 0.25, 0.25, 1.2, 6, -1.1, 2.1, 0).ball(0xff5f8f, 0.25, 0, 4.1, 0, 1, 1, 1, 0); },
    mesa: (l) => { l.cyl(0xb9623a, 9, 13, 7, 9, 0, 3, 0).cyl(0xd98a55, 8, 9, 4, 9, 0, 8.5, 0, 0, 0.2).cyl(0xb9623a, 7.2, 8, 5, 9, 0, 13, 0, 0, 0.5).cyl(0xe3a068, 6.6, 7.2, 1.6, 9, 0, 16.3, 0, 0, 0.3); },
    bones: (l) => { for (let i = 0; i < 4; i++) l.add(new THREE.TorusGeometry(1 - i * 0.12, 0.09, 4, 8, Math.PI), 0xf3ead6, 0, 0, i * 0.7); },
    palm: (l) => { let x = 0, y = 0; for (let i = 0; i < 6; i++) { l.cyl(i % 2 ? 0x9a7148 : 0x8a633d, 0.2, 0.26, 1.25, 5, x, y + 0.6, 0, 0, 0, -0.06 * i); x += 0.08 * i; y += 1.15; } for (let i = 0; i < 8; i++) { const a = (i / 8) * TAU; l.box(i % 2 ? 0x3f9a45 : 0x56b04a, 1.7, 0.08, 0.6, x + Math.cos(a) * 0.9, y + 0.25, Math.sin(a) * 0.9, 0, -a, 0.18).box(i % 2 ? 0x3f9a45 : 0x56b04a, 1.6, 0.07, 0.42, x + Math.cos(a) * 2.25, y - 0.1, Math.sin(a) * 2.25, 0, -a, -0.55); } for (let i = 0; i < 3; i++) l.ball(0x6b4423, 0.24, x + Math.cos(i * 2.1) * 0.35, y - 0.1, Math.sin(i * 2.1) * 0.35, 1, 1, 1, 0); },
    bush: (l) => { l.ball(0x4f9a3f, 1, 0, 0.5, 0, 1.3, 0.85, 1.1, 0).ball(0xff5f8f, 0.18, 0.6, 1, 0.5, 1, 1, 1, 0).ball(0xff5f8f, 0.18, -0.5, 1.1, 0.4, 1, 1, 1, 0); },
    hut: (l, g) => { l.box(0xf6e7c8, 4.6, 2.6, 4, 0, 1.3, 0).cyl(0xc99a4b, 0, 4.4, 2.4, 8, 0, 3.8, 0); g.box(0x37c6d8, 1.4, 1.4, 0.05, 0, 1.3, 2.03).box(0x37c6d8, 1.4, 1.4, 0.05, 0, 1.3, -2.03); },
    umbrella: (l) => { l.cyl(0xf4f4f4, 0.05, 0.05, 2.4, 5, 0, 1.2, 0).cyl(0xff5252, 0, 1.6, 0.7, 8, 0, 2.5, 0).box(0xffe14d, 0.8, 0.15, 2, 1.4, 0.35, 0); },
    boat: (l) => { l.box(0xf4f7fa, 2, 1, 6, 0, 0.4, 0).cyl(0x7a5a38, 0.1, 0.1, 7, 5, 0, 4, 0); l.tri([0.1, 1.4, -0.2], [0.1, 7, 0], [0.1, 1.4, 3], 0xffffff); l.tri([0.1, 1.4, 3], [0.1, 7, 0], [0.1, 1.4, -0.2], 0xffffff); l.tri([-0.1, 1.4, -0.4], [-0.1, 6, 0], [-0.1, 1.4, -2.6], 0xff6b4a); l.tri([-0.1, 1.4, -2.6], [-0.1, 6, 0], [-0.1, 1.4, -0.4], 0xff6b4a); },
    lamp: (l, g) => { l.cyl(0x3a3d52, 0.09, 0.13, 7, 6, 0, 3.5, 0).box(0x3a3d52, 1.8, 0.1, 0.12, 0.85, 7, 0); g.box(0xffe6b8, 1, 0.12, 0.35, 1.4, 6.9, 0); },
  };
  const cache = {};
  const proto = (set, k) => cache[k] || (cache[k] = pair(set[k]));

  // ---------- textures ----------
  function canvasTex(w, h, draw, srgb) {
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    draw(c.getContext('2d'), w, h);
    const t = new THREE.CanvasTexture(c);
    if (srgb !== false) t.colorSpace = THREE.SRGBColorSpace;
    return t;
  }
  function roadTex(th, neon) {
    const t = canvasTex(512, 512, (g, w, h) => {
      g.fillStyle = th.road; g.fillRect(0, 0, w, h);
      for (let i = 0; i < 6000; i++) { g.fillStyle = Math.random() < 0.5 ? 'rgba(255,255,255,.045)' : 'rgba(0,0,0,.08)'; g.fillRect(Math.random() * w, Math.random() * h, 2, 3); }
      const X = (d) => (0.5 + d / 15.2) * w;                   // texture spans wall to wall
      g.fillStyle = neon ? '#262538' : 'rgba(0,0,0,.22)'; g.fillRect(0, 0, X(-6), h); g.fillRect(X(6), 0, w, h);
      g.fillStyle = 'rgba(0,0,0,.1)'; for (const d of [-3.7, 0, 3.7]) { g.fillRect(X(d - 1.1), 0, 14, h); g.fillRect(X(d + 0.7), 0, 14, h); }
      g.fillStyle = th.edge; g.fillRect(X(-5.95), 0, 8, h); g.fillRect(X(5.7), 0, 8, h);
      g.fillStyle = neon ? '#ff3fb4' : th.edge;
      for (const d of [-1.9, 1.9]) g.fillRect(X(d) - 3, 0, 6, h * 0.42);
    });
    t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 8;
    return t;
  }
  const windowTex = () => {
    const t = canvasTex(128, 256, (g, w, h) => {
      g.fillStyle = '#0a0a16'; g.fillRect(0, 0, w, h);
      const C = ['#ffd58a', '#8fe8ff', '#ff8fd6', '#fff3cf', '#7aa2ff'];
      for (let y = 6; y < h; y += 16) for (let x = 6; x < w; x += 16) { g.fillStyle = Math.random() < 0.42 ? C[Math.floor(Math.random() * 5)] : '#151630'; g.globalAlpha = 0.55 + Math.random() * 0.45; g.fillRect(x, y, 9, 9); g.globalAlpha = 1; }
    });
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    return t;
  };
  const softTex = () => canvasTex(64, 64, (g) => { const r = g.createRadialGradient(32, 32, 0, 32, 32, 32); r.addColorStop(0, 'rgba(255,255,255,1)'); r.addColorStop(0.35, 'rgba(255,255,255,.5)'); r.addColorStop(1, 'rgba(255,255,255,0)'); g.fillStyle = r; g.fillRect(0, 0, 64, 64); });
  const bannerTex = (text, a, b) => canvasTex(1024, 128, (g, w, h) => {
    g.fillStyle = a; g.fillRect(0, 0, w, h);
    for (let i = 0; i < 32; i++) for (let j = 0; j < 2; j++) { g.fillStyle = (i + j) % 2 ? '#fff' : '#111'; g.fillRect(i * 32, j * 14, 32, 14); g.fillRect(i * 32, h - 28 + j * 14, 32, 14); }
    g.fillStyle = b; g.font = '900 70px system-ui,Arial,sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(text, w / 2, h / 2 + 3);
  });

  function noise(x, z) { return Math.sin(x * 0.031 + z * 0.017) * 0.5 + Math.sin(x * 0.013 - z * 0.041 + 1.7) * 0.35 + Math.sin(x * 0.083 + z * 0.071 + 4) * 0.15; }

  // ---------- one loaded track ----------
  class World {
    constructor(track) {
      this.track = track; this.th = THEMES[track.id];
      this.group = new THREE.Group(); this.chunks = []; this.disposables = [];
      this.lit = this.keep(new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide }));
      this.glow = this.keep(new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide }));
      const r = TR.rng(track.def.seed + 99);
      this.nChunks = Math.ceil(track.total / CHUNK);
      this.scn = Array.from({ length: this.nChunks }, () => ({ lit: new Builder(), glow: new Builder() }));
      this.samples = []; for (let i = 0; i < track.n; i += 3) this.samples.push(i);
      this.sideBias = (s, side) => Math.sin(s / 170 + track.def.seed) * side;   // which side is the cliff
      this.road(); this.ground(r); this.cliffs(r); this.scatter(r); this.furniture(r);
      this.scn.forEach((c, i) => {
        for (const k of ['lit', 'glow']) if (!c[k].empty) this.mesh(c[k].geo(), this[k], i);
      });
      this.sky(r);
      this.scn = null;
    }
    keep(o) { this.disposables.push(o); return o; }
    mesh(geo, mat, chunk) {
      const m = new THREE.Mesh(this.keep(geo), mat); m.matrixAutoUpdate = false;
      this.group.add(m); if (chunk !== undefined) this.chunks.push({ m, i: chunk });
      return m;
    }
    chunkOf(s) { return this.scn[clamp(Math.floor(s / CHUNK), 0, this.nChunks - 1)]; }
    put(name, s, x, y, z, ry, k, ky, shade) {
      const p = proto(SCENERY, name), c = this.chunkOf(s);
      c.lit.stamp(p.lit, x, y, z, ry, k, ky, shade); if (!p.glow.empty) c.glow.stamp(p.glow, x, y, z, ry, k, ky);
    }
    nearest(x, z) {
      const T = this.track; let best = 1e9, bi = 0;
      for (const i of this.samples) { const dx = T.X[i] - x, dz = T.Z[i] - z, q = dx * dx + dz * dz; if (q < best) { best = q; bi = i; } }
      const h = T.H[bi], lat = (x - T.X[bi]) * Math.cos(h) + (z - T.Z[bi]) * Math.sin(h);
      return { dist: Math.sqrt(best), i: bi, s: bi * T.DS, side: lat < 0 ? -1 : 1 };
    }
    cliff(s, side) {                                          // rock wall height beside the road
      const b = this.sideBias(s, side);
      if (this.track.id === 'mountain') return b > 0.15 ? smooth(0.15, 0.6, b) * 15 : 0;
      if (this.track.id === 'desert') { const c = Math.sin(s / 210 + 2); return c > 0.2 ? smooth(0.2, 0.55, c) * 17 : 0; }
      return 0;
    }
    height(x, z, n) {
      const T = this.track, q = n || this.nearest(x, z), ry = T.Y[q.i], w = noise(x, z);
      const t = smooth(19, 75, q.dist);
      if (T.id === 'mountain') return ry - 0.7 + t * (this.sideBias(q.s, q.side) * 34 + w * 14);
      if (T.id === 'desert') return ry - 0.7 + t * (w * 11 + this.cliff(q.s, q.side) * 0.6);
      if (T.id === 'neon') return ry - 0.7 - t * 1.5;
      const br = (T.def.bridges || []).reduce((m, b) => Math.max(m, smooth(b[0] - 45, b[0] + 5, q.s) * (1 - smooth(b[1] - 5, b[1] + 45, q.s))), 0);
      const sea = q.side < 0 ? smooth(17, 48, q.dist) : 0, land = ry - 0.7 + t * (9 + w * 12);
      const dry = land + (-4 - land) * sea;
      return dry + (-5 - dry) * br;
    }

    road() {
      const T = this.track, tex = this.keep(roadTex(this.th, T.id === 'neon'));
      const mat = this.keep(T.id === 'neon' ? new THREE.MeshBasicMaterial({ map: tex }) : new THREE.MeshLambertMaterial({ map: tex }));
      const step = Math.round(CHUNK / T.DS), o = {};
      for (let c = 0; c < this.nChunks; c++) {
        const p = [], uv = [], idx = [], a = c * step, b = Math.min(T.n - 1, a + step);
        for (let i = a; i <= b; i++) {
          const s = i * T.DS;
          [-7.6, -2.6, 2.6, 7.6].forEach((d) => { T.place(s, d, 0, o); p.push(o.x, o.y, o.z); uv.push(0.5 + d / 15.2, s / 12); });
          if (i < b) { const q = (i - a) * 4; for (let j = 0; j < 3; j++) idx.push(q + j, q + j + 1, q + j + 4, q + j + 1, q + j + 5, q + j + 4); }
        }
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
        g.setIndex(idx); g.computeVertexNormals();
        this.mesh(g, mat, c);
        // verge / slab sides
        const B = this.scn[c].lit, col = T.id === 'neon' ? 0x2b2940 : T.id === 'coast' ? 0xe5cf95 : T.id === 'desert' ? 0xc78c4b : 0x6f7f48;
        for (let i = a; i < b; i++) for (const sd of [-1, 1]) {
          const s = i * T.DS, br = T.onBridge(s), w = br ? 0.4 : 4.6, dn = br ? -1.3 : -1.6;
          const A = T.place(s, sd * 7.6, 0), C = T.place(s + T.DS, sd * 7.6, 0), D = T.place(s, sd * (7.6 + w), dn), F = T.place(s + T.DS, sd * (7.6 + w), dn);
          const k = br ? 0xd9d4c8 : col, v = (q) => [q.x, q.y, q.z];
          if (sd > 0) { B.tri(v(A), v(D), v(C), k); B.tri(v(C), v(D), v(F), k); } else { B.tri(v(A), v(C), v(D), k); B.tri(v(C), v(F), v(D), k); }
        }
      }
    }

    ground(r) {
      const T = this.track, S = 8, R = 125, cells = new Map(), key = (a, b) => a * 100003 + b, th = this.th.ground;
      for (let i = 0; i < T.n; i += 8) {
        const cx = Math.floor(T.X[i] / S), cz = Math.floor(T.Z[i] / S), q = Math.ceil(R / S);
        for (let a = -q; a <= q; a++) for (let b = -q; b <= q; b++) if (a * a + b * b <= q * q) cells.set(key(cx + a, cz + b), [cx + a, cz + b]);
      }
      const verts = new Map();
      const at = (a, b) => {
        const k = key(a, b); let v = verts.get(k);
        if (!v) { const x = a * S + noise(a * 40, b * 33) * 2, z = b * S + noise(b * 37, a * 29) * 2, n = this.nearest(x, z); v = { p: [x, this.height(x, z, n), z], n }; verts.set(k, v); }
        return v;
      };
      const col = new THREE.Color(), c2 = new THREE.Color();
      const paint = (a, b, c) => {
        const y = (a.p[1] + b.p[1] + c.p[1]) / 3, steep = Math.max(a.p[1], b.p[1], c.p[1]) - Math.min(a.p[1], b.p[1], c.p[1]);
        const w = noise(a.p[0] * 3, a.p[2] * 3) * 0.5 + 0.5;
        if (T.id === 'coast') col.set(y < 3.2 ? th[0] : w > 0.5 ? th[1] : th[2]);
        else { col.set(th[0]).lerp(c2.set(th[1]), w); if (steep > 5.5) col.lerp(c2.set(th[2]), smooth(5.5, 9, steep)); }
        if (T.id === 'mountain' && y > 72) col.lerp(c2.set(0xffffff), smooth(72, 84, y + w * 8) * (1 - smooth(4, 8, steep)));
        return col.multiplyScalar(0.93 + r() * 0.12);
      };
      for (const [a, b] of cells.values()) {
        const p = at(a, b), q = at(a + 1, b), u = at(a, b + 1), v = at(a + 1, b + 1);
        const B = this.chunkOf(p.n.s).lit;
        B.tri(p.p, u.p, q.p, paint(p, u, q)); B.tri(q.p, u.p, v.p, paint(q, u, v));
      }
    }

    cliffs(r) {
      const T = this.track; if (T.id !== 'mountain' && T.id !== 'desert') return;
      const rows = [[9.6, -1.2], [10.6, 0.4], [12.6, 0.75], [15.5, 1], [21, 0.92], [29, -0.25]], S = 7;
      const cols = T.id === 'desert' ? [0xb9623a, 0xd98a55, 0xb05a35, 0xe3a068, 0xd79a5a] : [0x6d675f, 0x7d766c, 0x8b8478, 0x6f8a48, 0x64803f];
      for (const sd of [-1, 1]) {
        const jit = (j, k) => rows.map((q, i) => { const n = TR.rng(j * 31 + i * 7 + (sd + 2) * 1009 + k)(); return n; });
        const line = (j) => {
          const s = j * S, amp = this.cliff(s, sd), n = jit(j, 0);
          return rows.map((q, i) => { const o = T.place(s, sd * (q[0] + (i ? n[i] * 1.8 : 0)), 0); const up = i ? amp * q[1] * (0.75 + n[i] * 0.5) - (i === 5 ? 3 : 0) : q[1]; return { v: [o.x, o.y + (amp < 0.6 ? Math.min(up, -1) - 1.2 : up), o.z], amp }; });
        };
        let prev = line(0);
        for (let j = 1; j * S < T.total; j++) {
          const cur = line(j);
          if (prev[0].amp > 0 || cur[0].amp > 0) {
            const B = this.chunkOf(j * S).lit;
            for (let i = 0; i < 5; i++) {
              const c = tmpColor(cols[i], 0.9 + r() * 0.2), a = prev[i].v, b = cur[i].v, p = prev[i + 1].v, q = cur[i + 1].v;
              if (sd > 0) { B.tri(a, p, b, c); B.tri(b, p, q, c); } else { B.tri(a, b, p, c); B.tri(b, q, p, c); }
            }
          }
          prev = cur;
        }
      }
    }

    scatter(r) {
      const T = this.track, o = {};
      const spot = (s, d, clear) => {
        T.place(s, d, 0, o); const n = this.nearest(o.x, o.z);
        if (n.dist < clear) return null;
        const wall = this.cliff(n.s, n.side);
        if (wall > 0.5 && n.dist < 31) return null;
        return { x: o.x, z: o.z, y: this.height(o.x, o.z, n), n };
      };
      if (T.id === 'neon') return this.city(r, spot);
      const list = {
        mountain: [['pine', 60, 0.8, 1.7], ['snowpine', 14, 0.8, 1.6], ['stone', 12, 0.6, 1.8], ['flowers', 14, 0.8, 1.3]],
        desert: [['cactus', 42, 0.7, 1.4], ['stone', 34, 0.6, 2.4], ['bones', 8, 0.8, 1.3], ['bush', 10, 0.5, 0.9]],
        coast: [['palm', 52, 0.8, 1.35], ['bush', 26, 0.7, 1.4], ['flowers', 14, 0.8, 1.4], ['umbrella', 8, 0.9, 1.1]],
      }[T.id];
      const pick = () => { let q = r() * 100; for (const e of list) { q -= e[1]; if (q < 0) return e; } return list[0]; };
      for (let s = 0; s < T.total; s += T.id === 'desert' ? 5 : 3.2) for (const sd of [-1, 1]) {
        const e = pick(), d = 11.5 + Math.pow(r(), 1.6) * 75, p = spot(s, sd * d, 11);
        if (!p || (T.id === 'coast' && p.y < 1)) continue;
        const k = e[2] + r() * (e[3] - e[2]);
        this.put(e[0], s, p.x, p.y - 0.35, p.z, r() * TAU, k, k, 0.85 + r() * 0.3);
      }
      const big = { mountain: ['cabin', 260, 20, 14], desert: ['mesa', 95, 60, 45], coast: ['hut', 130, 18, 14] }[T.id];
      for (let s = 60; s < T.total; s += big[1] * (0.7 + r() * 0.6)) {
        const sd = r() < 0.5 ? -1 : 1, p = spot(s, sd * (big[2] + r() * big[3]), big[2] - 3);
        if (p && (T.id !== 'coast' || p.y > 1)) this.put(big[0], s, p.x, p.y - 0.5, p.z, -T.heading(s) + (sd > 0 ? -1 : 1) * 1.57, 0.9 + r() * 0.7);
      }
      if (T.id === 'coast') for (let s = 40; s < T.total; s += 90) { const q = T.place(s, -(75 + r() * 45), 0), n = this.nearest(q.x, q.z); if (this.height(q.x, q.z, n) < -1.5) this.put('boat', s, q.x, 0, q.z, r() * TAU, 1 + r() * 0.8); }
    }

    city(r, spot) {
      const T = this.track, tex = this.keep(windowTex()), mat = this.keep(new THREE.MeshBasicMaterial({ map: tex, vertexColors: true }));
      const parts = Array.from({ length: this.nChunks }, () => ({ p: [], u: [], c: [] }));
      const NE = [0xff2fa8, 0x29e7ff, 0xffd02e, 0x8b5cff, 0x3dffa2];
      const tower = (s, x, y, z, ry, w, h, d) => {
        const g = new THREE.BoxGeometry(w, h, d).toNonIndexed(), P = g.attributes.position.array, U = g.attributes.uv.array, N = g.attributes.normal.array;
        const q = parts[clamp(Math.floor(s / CHUNK), 0, this.nChunks - 1)], c = Math.cos(ry), n = Math.sin(ry), t = 0.55 + r() * 0.45, ou = Math.floor(r() * 8) / 8;
        for (let i = 0, j = 0; i < P.length; i += 3, j += 2) {
          q.p.push(x + P[i] * c + P[i + 2] * n, y + h / 2 + P[i + 1], z - P[i] * n + P[i + 2] * c);
          const roof = Math.abs(N[i + 1]) > 0.5, wide = Math.abs(N[i]) > 0.5 ? d : w;
          q.u.push(roof ? 0.01 : ou + (U[j] * Math.max(1, Math.round(wide / 1.9))) / 8, roof ? 0.01 : (U[j + 1] * Math.max(1, Math.round(h / 2.5))) / 16);
          q.c.push(t, t, t);
        }
        g.dispose();
      };
      for (let s = 0; s < T.total; s += 17) for (const sd of [-1, 1]) for (const row of [0, 1]) {
        if (row && r() < 0.35) continue;
        const w = 11 + r() * 5, d = 10 + r() * 6, h = (row ? 32 : 12) + Math.pow(r(), 2) * (row ? 70 : 42);
        const p = spot(s + r() * 4, sd * ((row ? 44 : 21) + r() * (row ? 25 : 5)), row ? 26 : 19.5); if (!p) continue;
        const ry = -T.heading(s);
        tower(s, p.x, p.y - 1, p.z, ry, w, h, d);
        const G = this.chunkOf(s).glow, c = NE[Math.floor(r() * 5)], cs = Math.cos(ry), sn = Math.sin(ry);
        if (r() < 0.6) { const one = new Builder().box(c, w + 0.2, 0.35, d + 0.2, 0, 0, 0); G.stamp(one, p.x, p.y + h * (0.3 + r() * 0.65), p.z, ry); }
        if (!row && r() < 0.65) { const lx = -sd * (w / 2 + 0.9), sg = new Builder().box(c, 1.5, 6, 0.3, 0, 0, 0).box(0x0a0a16, 1.1, 5.5, 0.4, 0, 0, 0); for (let i = 0; i < 4; i++) sg.box(NE[Math.floor(r() * 5)], 0.7, 0.8, 0.5, 0, 2 - i * 1.3, 0); G.stamp(sg, p.x + lx * cs, p.y + 7, p.z - lx * sn, ry); }
      }
      parts.forEach((q, i) => {
        if (!q.p.length) return;
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.Float32BufferAttribute(q.p, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(q.u, 2)); g.setAttribute('color', new THREE.Float32BufferAttribute(q.c, 3));
        this.mesh(g, mat, i);
      });
      for (let s = 20; s < T.total; s += 42) for (const sd of [-1, 1]) { const q = T.place(s, sd * 8.6, -0.3); this.put('lamp', s, q.x, q.y, q.z, -q.h + (sd > 0 ? Math.PI : 0), 1); }
      for (let s = 210; s < T.L - 100; s += 330) for (let i = 0; i < 7; i++) this.arch(s + i * 7, NE[i % 5], 9, 0.22);   // neon light tunnels
    }

    arch(s, color, R, th) {
      const T = this.track, G = this.chunkOf(s).glow, q = T.place(s, 0, 0);
      const b = new Builder().add(new THREE.TorusGeometry(R, th, 5, 18, Math.PI), color, 0, -0.5, 0);
      G.stamp(b, q.x, q.y, q.z, -q.h);
    }

    furniture(r) {
      const T = this.track;
      const at = (B, b, s, d, up, turn) => { const q = T.place(s, d, up || 0); B.stamp(b, q.x, q.y, q.z, -q.h + (turn || 0)); };
      // chevron boards on the outside of real bends, so the TV player reads the road early
      const mk = (side) => { const b = pair((l, g) => { l.box(0x2a2a2e, 0.12, 1.3, 0.12, 0, 0.6, 0).box(T.id === 'neon' ? 0x14121f : 0xd22f27, 2, 1.25, 0.1, 0, 1.75, 0); for (const sg of [-1, 1]) g.box(T.id === 'neon' ? 0xffd02e : 0xffffff, 0.8, 0.26, 0.06, side * 0.05, 1.75 + sg * 0.24, 0.08, 0, 0, -side * sg * 0.8); }); return b; };
      const chev = { 1: mk(1), '-1': mk(-1) };
      for (let s = 40; s < T.L; s += 14) { const k = T.curv(s); if (Math.abs(k) > 0.0085) { const dir = Math.sign(k), c = this.chunkOf(s); at(c.lit, chev[dir].lit, s, -dir * 8.5, -0.2, dir * 0.35); at(c.glow, chev[dir].glow, s, -dir * 8.5, -0.2, dir * 0.35); } }
      // rails: valley side of the mountain, both sides of bridges, sea side
      const post = new Builder().box(0xc9ced4, 0.16, 1, 0.16, 0, 0.3, 0), steel = 0xd7dce1;
      for (let s = 0; s < T.total - 4; s += 4) for (const sd of [-1, 1]) {
        const br = T.onBridge(s), want = br || (T.id === 'mountain' && this.sideBias(s, sd) < -0.1) || (T.id === 'coast' && sd < 0);
        if (T.id === 'neon' || want) {
          const a = T.place(s, sd * 7.85, 0), b = T.place(s + 4, sd * 7.85, 0), B = T.id === 'neon' ? this.chunkOf(s).glow : this.chunkOf(s).lit;
          const c = T.id === 'neon' ? (Math.floor(s / 40) % 2 ? 0xff2fa8 : 0x29e7ff) : br ? 0xffffff : steel, y0 = T.id === 'neon' ? 0.25 : 0.5, y1 = T.id === 'neon' ? 0.42 : 0.85;
          B.tri([a.x, a.y + y0, a.z], [b.x, b.y + y0, b.z], [a.x, a.y + y1, a.z], c); B.tri([a.x, a.y + y1, a.z], [b.x, b.y + y0, b.z], [b.x, b.y + y1, b.z], c);
          if (T.id !== 'neon') at(this.chunkOf(s).lit, post, s, sd * 7.95, 0);
        }
      }
      for (const b of T.def.bridges || []) {
        const leg = new Builder().box(0xe8e2d4, 1.6, 22, 1.6, -5, -12, 0).box(0xe8e2d4, 1.6, 22, 1.6, 5, -12, 0).box(0xd5cebe, 14, 1, 2, 0, -1.6, 0);
        for (let s = b[0] + 10; s < b[1]; s += 30) at(this.chunkOf(s).lit, leg, s, 0, 0);
        const tower = new Builder().box(0xff7a59, 1, 20, 1, -8.8, 6, 0).box(0xff7a59, 1, 20, 1, 8.8, 6, 0).box(0xff7a59, 18.6, 1, 1, 0, 14, 0).box(0xff7a59, 18.6, 0.8, 0.8, 0, 9.5, 0);
        for (const f of [0.25, 0.75]) {
          const s = b[0] + (b[1] - b[0]) * f; at(this.chunkOf(s).lit, tower, s, 0, 0);
          for (const sd of [-1, 1]) for (let j = -5; j <= 5; j++) if (j) { const p = T.place(s, sd * 8.8, 15), q = T.place(s + j * 9, sd * 8, 0.8), B = this.chunkOf(s).lit; B.tri([p.x, p.y, p.z], [q.x, q.y, q.z], [p.x, p.y - 0.25, p.z], 0xffffff); B.tri([q.x, q.y, q.z], [q.x, q.y + 0.2, q.z], [p.x, p.y, p.z], 0xffffff); }
        }
      }
      if (T.id === 'mountain') for (const s0 of [700, 1750]) for (let s = s0; s < s0 + 84; s += 6) { // snow shelter you ride through
        const f = new Builder().box(0x9a9488, 0.7, 6.2, 0.7, -9, 2.7, 0).box(0x9a9488, 0.7, 6.2, 0.7, 9, 2.7, 0).box(0x857f74, 19.5, 0.6, 6.4, 0, 6, 0, 0, 0, 0).box(0xf6fbff, 19.9, 0.35, 6.4, 0, 6.45, 0);
        at(this.chunkOf(s).lit, f, s, 0, 0);
        if ((s - s0) % 12 === 0) at(this.chunkOf(s).glow, new Builder().box(0xffd98a, 2.2, 0.12, 0.4, 0, 5.62, 0), s, 0, 0);
      }
      if (T.id === 'desert') for (const s of [520, 1330, 2240]) {   // natural stone arches
        const b = new Builder(), q = TR.rng(s); for (let i = 0; i <= 12; i++) { const a = (i / 12) * Math.PI, w = 2 + q() * 1.2; b.ball(i % 2 ? 0xc87847 : 0xb9623a, w, Math.cos(a) * 13.5, Math.sin(a) * 12 - 1, (q() - 0.5) * 1.5, 1.15, 1, 1.4, 0); }
        at(this.chunkOf(s).lit, b, s, 0, 0);
      }
      const gate = (s, tex) => {
        const c = this.chunkOf(s); at(c.lit, new Builder().box(0xe9edf2, 0.6, 7.5, 0.6, -8.3, 3.5, 0).box(0xe9edf2, 0.6, 7.5, 0.6, 8.3, 3.5, 0), s, 0, 0);
        const m = new THREE.Mesh(this.keep(new THREE.PlaneGeometry(17, 2.1)), this.keep(new THREE.MeshBasicMaterial({ map: this.keep(tex) })));
        const q = T.place(s, 0, 6.6); m.position.set(q.x, q.y, q.z); m.rotation.y = -q.h; this.group.add(m);
        const line = new Builder(); for (let i = 0; i < 12; i++) for (let j = 0; j < 2; j++) line.box((i + j) % 2 ? 0xffffff : 0x111111, 1, 0.02, 1, -5.5 + i, 0.05, j); at(c.lit, line, s, 0, 0);
      };
      gate(24, bannerTex('START', '#1c2233', '#ffd02e')); gate(T.L, bannerTex('FINISH', '#e23a2e', '#ffffff'));
      for (const s of [T.L - 14, T.L + 14]) for (const sd of [-1, 1]) for (let i = 0; i < 7; i++) { // balloons
        const c = [0xff4d6d, 0xffd02e, 0x36d6ff, 0x3dffa2][i % 4]; at(this.chunkOf(s).lit, new Builder().ball(c, 0.55, (i % 3) * 0.8 - 0.8, 3.4 + Math.floor(i / 3) * 1 + (i % 2) * 0.4, 0, 1, 1.2, 1, 1).cyl(0xffffff, 0.015, 0.015, 3, 3, 0, 1.6, 0), s, sd * 9.2, 0);
      }
    }

    sky(r) {
      const th = this.th, T = this.track; this.far = new THREE.Group(); this.group.add(this.far);
      const g = this.keep(new THREE.SphereGeometry(850, 24, 16)), P = g.attributes.position, C = [], a = new THREE.Color(), b = new THREE.Color();
      for (let i = 0; i < P.count; i++) { const y = P.getY(i) / 850; if (y > 0.28) a.set(th.mid).lerp(b.set(th.top), smooth(0.28, 0.85, y)); else a.set(th.low).lerp(b.set(th.mid), smooth(0.02, 0.28, y)); C.push(a.r, a.g, a.b); }
      g.setAttribute('color', new THREE.Float32BufferAttribute(C, 3));
      const dome = new THREE.Mesh(g, this.keep(new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide, fog: false, depthWrite: false }))); dome.renderOrder = -10; this.far.add(dome);
      const soft = this.keep(softTex()), dir = new THREE.Vector3(...th.sunPos).normalize();
      const sun = new THREE.Sprite(this.keep(new THREE.SpriteMaterial({ map: soft, color: T.id === 'neon' ? 0xc9d2ff : 0xfff3d0, fog: false, depthWrite: false, blending: THREE.AdditiveBlending })));
      sun.position.copy(dir).multiplyScalar(760); sun.scale.setScalar(T.id === 'neon' ? 130 : 300); sun.renderOrder = -9; this.far.add(sun);
      const B = new Builder(), cloud = new Builder(), W = 620;
      for (let layer = 0; layer < 2; layer++) {               // ridge or skyline silhouettes
        const n = 72, col = th.ridge[1 - layer], R = W - layer * 70; let py = 0;
        for (let i = 0; i <= n; i++) {
          const t = (i / n) * TAU, base = T.id === 'mountain' ? 105 : T.id === 'coast' ? 34 : T.id === 'desert' ? 55 : 80;
          const y = (0.35 + 0.65 * Math.abs(Math.sin(t * 3 + layer) * Math.sin(t * 7.3 + layer * 2)) + r() * 0.18) * base * (layer ? 0.7 : 1), q = [Math.cos(t) * R, 0, Math.sin(t) * R];
          if (i) { const u = ((i - 1) / n) * TAU, p = [Math.cos(u) * R, 0, Math.sin(u) * R], h0 = T.id === 'neon' ? y : py; const A = [p[0], h0, p[2]], D = [q[0], y, q[2]], a0 = [p[0], -160, p[2]], d0 = [q[0], -160, q[2]];
            if (T.id !== 'coast' || (i > 8 && i < 40)) { B.tri(a0, d0, A, col); B.tri(A, d0, D, col); }
            if (T.id === 'mountain' && !layer && Math.max(h0, y) > 78) { const m = (v) => [v[0] * 0.995, v[1] * 0.8, v[2] * 0.995], f = (v) => [v[0] * 0.995, v[1], v[2] * 0.995]; B.tri(m(A), m(D), f(A), 0xf7fbff); B.tri(f(A), m(D), f(D), 0xf7fbff); } }
          py = y;
        }
      }
      const flat = this.keep(new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide, fog: false }));
      this.ridge = new THREE.Mesh(this.keep(B.geo()), flat); this.ridge.renderOrder = -8; this.far.add(this.ridge);
      if (T.id !== 'neon') { for (let i = 0; i < 16; i++) { const t = r() * TAU, y = 130 + r() * 170; for (let j = 0; j < 5; j++) cloud.ball(0xffffff, 14 + r() * 12, Math.cos(t) * 560 + (j - 2) * 20 * Math.sin(t), y + r() * 8, Math.sin(t) * 560 - (j - 2) * 20 * Math.cos(t), 1.2, 0.5, 1, 1); } const cm = new THREE.Mesh(this.keep(cloud.geo()), this.keep(new THREE.MeshBasicMaterial({ color: T.id === 'desert' ? 0xffe9cf : 0xffffff, fog: false, transparent: true, opacity: 0.85, depthWrite: false }))); cm.renderOrder = -7; this.clouds = cm; this.far.add(cm); }
      else { const p = []; for (let i = 0; i < 500; i++) { const t = r() * TAU, y = 0.12 + r() * 0.85, q = Math.sqrt(1 - y * y); p.push(Math.cos(t) * q * 800, y * 800, Math.sin(t) * q * 800); } const sg = this.keep(new THREE.BufferGeometry()); sg.setAttribute('position', new THREE.Float32BufferAttribute(p, 3)); this.far.add(new THREE.Points(sg, this.keep(new THREE.PointsMaterial({ color: 0xffffff, size: 2.2, sizeAttenuation: false, fog: false })))); }
      const plane = new THREE.Mesh(this.keep(new THREE.CircleGeometry(820, 40)), this.keep(new THREE.MeshLambertMaterial({ color: th.plane }))); plane.rotation.x = -Math.PI / 2; plane.position.y = T.id === 'coast' ? 0 : -14; this.plane = plane; this.group.add(plane);
    }

    view(s, cam, ahead) {                                            // show only what is near, move the far things along
      const c = Math.floor(s / CHUNK);
      for (const q of this.chunks) q.m.visible = q.i >= c - 1 && q.i <= c + ahead;
      this.far.position.set(cam.position.x, cam.position.y * 0.85, cam.position.z);
      this.plane.position.x = cam.position.x; this.plane.position.z = cam.position.z;
      if (this.clouds) this.clouds.rotation.y += 0.00006;
    }
    dispose() { this.disposables.forEach((d) => d.dispose()); }
  }
  const tc = new THREE.Color();
  function tmpColor(hex, k) { return tc.set(hex).multiplyScalar(k).clone(); }

  // ---------- the bike and rider, seen from behind ----------
  function makeBike(lit, glow) {
    const g = new THREE.Group(), body = new THREE.Group(), rider = new THREE.Group(), front = new THREE.Group();
    const add = (to, f) => { const p = pair(f); if (!p.lit.empty) to.add(new THREE.Mesh(p.lit.geo(), lit)); if (!p.glow.empty) to.add(new THREE.Mesh(p.glow.geo(), glow)); };
    const wheel = (w) => { const m = new THREE.Group(); add(m, (l) => { l.add(new THREE.TorusGeometry(0.3, 0.1, 8, 18), 0x15161a, 0, 0, 0, 0, Math.PI / 2, 0, 1, 1, w); for (let i = 0; i < 5; i++) l.box(0xd8dde2, 0.05, 0.56, 0.05, 0, 0, 0, (i / 5) * Math.PI); l.cyl(0xffb21a, 0.08, 0.08, 0.16, 8, 0, 0, 0, 0, 0, Math.PI / 2); }); return m; };
    const RED = 0xe8322a, WHITE = 0xf7f7f5, DARK = 0x22252c;
    const rear = wheel(1.35), fw = wheel(1); rear.position.set(0, 0.4, 0.68); fw.position.set(0, 0.4, -0.78);
    add(body, (l, q) => {
      l.box(DARK, 0.34, 0.42, 0.6, 0, 0.55, -0.05).box(0x5a616b, 0.4, 0.24, 0.4, 0, 0.48, -0.1);
      l.add(new THREE.IcosahedronGeometry(0.34, 1), RED, 0, 0.92, -0.28, 0, 0, 0, 0.75, 0.62, 1.15);
      l.box(DARK, 0.3, 0.1, 0.62, 0, 0.9, 0.24, 0.1).box(RED, 0.3, 0.2, 0.42, 0, 0.98, 0.62, 0.4).box(WHITE, 0.31, 0.06, 0.36, 0, 1.03, 0.68, 0.4);
      l.box(0x8a929c, 0.08, 0.08, 0.7, -0.14, 0.42, 0.36).box(0x8a929c, 0.08, 0.08, 0.7, 0.14, 0.42, 0.36);
      for (const s of [-1, 1]) { l.cyl(0xc4cad1, 0.085, 0.07, 0.62, 9, s * 0.25, 0.66, 0.62, Math.PI / 2 - 0.25); q.cyl(0xff9a3c, 0.05, 0.05, 0.03, 8, s * 0.25, 0.74, 0.93, Math.PI / 2 - 0.25); l.box(RED, 0.05, 0.4, 0.5, s * 0.22, 0.7, -0.35, 0, 0, s * 0.12); }
      q.box(0xff2218, 0.26, 0.08, 0.05, 0, 1.0, 0.86).box(0xffa51a, 0.07, 0.05, 0.05, -0.22, 0.95, 0.84).box(0xffa51a, 0.07, 0.05, 0.05, 0.22, 0.95, 0.84);
      l.box(DARK, 0.2, 0.14, 0.03, 0, 0.78, 0.92, -0.3).box(WHITE, 0.17, 0.11, 0.035, 0, 0.78, 0.925, -0.3);
    });
    add(front, (l, q) => { for (const s of [-1, 1]) l.cyl(0xb9c0c8, 0.035, 0.04, 0.85, 7, s * 0.13, 0.75, -0.66, 0.35); l.box(RED, 0.22, 0.05, 0.5, 0, 0.76, -0.78).box(RED, 0.36, 0.3, 0.3, 0, 1.08, -0.68, -0.3).box(0x9fd8ee, 0.3, 0.26, 0.04, 0, 1.3, -0.62, 0.6); l.cyl(0x15161a, 0.028, 0.028, 0.86, 7, 0, 1.13, -0.5, 0, 0, Math.PI / 2); q.box(0xfff6d0, 0.26, 0.12, 0.04, 0, 1.06, -0.86); for (const s of [-1, 1]) l.box(DARK, 0.16, 0.09, 0.03, s * 0.46, 1.32, -0.54).cyl(DARK, 0.015, 0.015, 0.22, 5, s * 0.4, 1.22, -0.52); });
    front.add(fw);
    add(rider, (l, q) => {
      const SUIT = 0x2456d6, B2 = 0x173a96;
      l.box(B2, 0.36, 0.26, 0.34, 0, 1.06, 0.26).box(SUIT, 0.44, 0.62, 0.3, 0, 1.4, 0.06, -0.5).box(SUIT, 0.54, 0.24, 0.3, 0, 1.6, -0.06, -0.5);
      q.box(0xffd02e, 0.09, 0.3, 0.02, 0.05, 1.47, 0.2, -0.5, 0, 0.25).box(0xffd02e, 0.24, 0.07, 0.02, 0, 1.59, 0.13, -0.5);
      l.add(new THREE.IcosahedronGeometry(0.21, 2), WHITE, 0, 1.88, -0.2, 0, 0, 0, 1, 1.06, 1.12); l.box(RED, 0.07, 0.05, 0.4, 0, 2.09, -0.16).box(0x14161c, 0.32, 0.13, 0.12, 0, 1.88, -0.38).box(RED, 0.43, 0.05, 0.36, 0, 1.8, -0.18);
      for (const s of [-1, 1]) {
        l.box(SUIT, 0.15, 0.42, 0.15, s * 0.33, 1.46, -0.17, 0.75, 0, s * 0.3).box(SUIT, 0.13, 0.4, 0.13, s * 0.4, 1.24, -0.37, 1.1, 0, 0).box(0x15161a, 0.13, 0.13, 0.16, s * 0.38, 1.14, -0.5);
        l.box(B2, 0.19, 0.19, 0.55, s * 0.24, 0.98, 0.02, 0.15, s * 0.2, 0).box(B2, 0.16, 0.5, 0.18, s * 0.28, 0.68, -0.12, -0.5).box(0x15161a, 0.15, 0.13, 0.32, s * 0.27, 0.43, 0.02);
      }
    });
    body.add(front, rear, rider); g.add(body); g.scale.setScalar(1.12);
    return { g, body, rider, front, rear, fw };
  }

  // ---------- renderer, camera, effects ----------
  class Stage {
    constructor(canvas) {
      this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
      this.scene = new THREE.Scene(); this.cam = new THREE.PerspectiveCamera(62, 16 / 9, 0.3, 900);
      this.scene.fog = new THREE.Fog(0xffffff, 80, 400);
      this.hemi = new THREE.HemisphereLight(0xffffff, 0x888888, 1.4); this.sun = new THREE.DirectionalLight(0xffffff, 2.2);
      this.scene.add(this.hemi, this.sun, this.sun.target);
      this.lit = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
      this.glow = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide });
      this.bike = makeBike(this.lit, this.glow); this.scene.add(this.bike.g);
      const sh = new THREE.MeshBasicMaterial({ map: softTex(), color: 0x000000, transparent: true, opacity: 0.55, depthWrite: false });
      this.shadow = new THREE.Mesh(new THREE.PlaneGeometry(1.7, 3), sh); this.scene.add(this.shadow);
      this.bubble = new THREE.Mesh(new THREE.IcosahedronGeometry(1.55, 2), new THREE.MeshBasicMaterial({ color: 0x57dcff, transparent: true, opacity: 0.2, depthWrite: false, blending: THREE.AdditiveBlending })); this.scene.add(this.bubble);
      this.wire = new THREE.Mesh(new THREE.IcosahedronGeometry(1.57, 1), new THREE.MeshBasicMaterial({ color: 0xb8f2ff, wireframe: true, transparent: true, opacity: 0.16 })); this.bubble.add(this.wire);
      this.flames = [-1, 1].map((s) => { const m = new THREE.Mesh(new THREE.ConeGeometry(0.11, 1, 8), new THREE.MeshBasicMaterial({ color: 0x59e2ff, transparent: true, opacity: 0.85, blending: THREE.AdditiveBlending, depthWrite: false })); m.rotation.x = Math.PI / 2; m.position.set(s * 0.25, 0.76, 1.4); this.bike.body.add(m); return m; });
      this.geos = {};
      this.initParticles(); this.pool = new Map(); this.o = {}; this.p2 = {};
      this.lean = 0; this.camD = 0; this.shake = 0; this.fov = 62; this.quality = 0; this.ms = 16; this.frames = 0; this.t = 0;
      this.resize();
    }
    setTrack(track) {
      if (this.world) { this.scene.remove(this.world.group); this.world.dispose(); }
      this.clearItems();
      this.world = new World(track); this.scene.add(this.world.group);
      const th = this.world.th;
      this.scene.fog.color.set(th.fog); this.scene.fog.near = th.near; this.scene.fog.far = th.far;
      this.scene.background = new THREE.Color(th.fog);
      this.hemi.color.set(th.amb); this.hemi.groundColor.set(th.gnd); this.hemi.intensity = th.ambI; this.sun.color.set(th.sun); this.sun.intensity = th.sunI;
      this.weather(track.id); this.frames = 0;
    }
    resize() {
      const w = window.innerWidth, h = window.innerHeight, target = [900, 720, 576, 480][this.quality];
      this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, target / h));
      this.renderer.setSize(w, h, false); this.cam.aspect = w / h; this.cam.updateProjectionMatrix();
    }
    itemMesh(kind) {
      if (!this.geos[kind]) { const p = pair(MODELS[kind]); this.geos[kind] = [p.lit.empty ? null : [p.lit.geo(), this.lit], p.glow.empty ? null : [p.glow.geo(), this.glow]].filter(Boolean); }
      const g = new THREE.Group(); this.geos[kind].forEach(([a, m]) => g.add(new THREE.Mesh(a, m)));
      return g;
    }
    clearItems() { for (const m of this.pool.values()) this.scene.remove(m); this.pool.clear(); this.free = {}; }

    initParticles() {
      const n = 320; this.pn = n; this.pp = new Float32Array(n * 3).fill(-9999); this.pc = new Float32Array(n * 3); this.pv = new Float32Array(n * 3); this.pl = new Float32Array(n); this.pi = 0;
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(this.pp, 3)); g.setAttribute('color', new THREE.BufferAttribute(this.pc, 3));
      this.pts = new THREE.Points(g, new THREE.PointsMaterial({ size: 0.26, vertexColors: true, map: softTex(), transparent: true, depthWrite: false })); this.pts.frustumCulled = false; this.scene.add(this.pts);
    }
    burst(x, y, z, n, colors, speed, life, up) {
      for (let j = 0; j < n; j++) {
        const i = this.pi; this.pi = (i + 1) % this.pn; tmpC.set(colors[j % colors.length]);
        this.pp.set([x, y, z], i * 3); this.pc.set([tmpC.r, tmpC.g, tmpC.b], i * 3);
        const a = Math.random() * TAU, q = Math.random() * speed; this.pv.set([Math.cos(a) * q, (up || 0) + Math.random() * speed, Math.sin(a) * q], i * 3); this.pl[i] = life * (0.6 + Math.random() * 0.6);
      }
    }
    weather(id) {
      if (this.rain) { this.scene.remove(this.rain); this.rain.geometry.dispose(); this.rain = null; }
      const n = { mountain: 160, neon: 260, desert: 130, coast: 0 }[id]; if (!n) return;
      const p = [], line = id === 'neon'; for (let i = 0; i < n; i++) { const x = (Math.random() - 0.5) * 44, y = Math.random() * 16, z = (Math.random() - 0.5) * 44; p.push(x, y, z); if (line) p.push(x, y + 0.7, z); }
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
      this.rain = line ? new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: 0x9db8ff, transparent: true, opacity: 0.35 }))
        : new THREE.Points(g, new THREE.PointsMaterial({ color: id === 'mountain' ? 0xffffff : 0xffe0ad, size: id === 'mountain' ? 0.2 : 0.12, map: softTex(), transparent: true, opacity: 0.85, depthWrite: false }));
      this.rain.frustumCulled = false; this.rainV = { mountain: 2.2, neon: 22, desert: 0.5 }[id]; this.rainStep = line ? 2 : 1; this.scene.add(this.rain);
    }

    event(e, ride) {
      const p = ride.track.place(ride.s, ride.d, ride.h + 0.9, this.p2);
      if (e.k === 'coin') this.burst(p.x, p.y, p.z, 7, [0xffd83d, 0xfff3b0], 3, 0.45, 1);
      if (e.k === 'crash') { this.shake = 1; this.burst(p.x, p.y, p.z, 46, [0xff9a3c, 0xffffff, 0x777777], 9, 0.9, 2); }
      if (e.k === 'block') { this.shake = 0.5; this.burst(p.x, p.y, p.z, 40, [0x57dcff, 0xffffff], 9, 0.7, 2); }
      if (e.k === 'scrape') { this.shake = 0.35; const q = ride.track.place(ride.s, e.side * 7.7, 0.6); this.burst(q.x, q.y, q.z, 18, [0xffd27a, 0xffffff], 6, 0.5, 2); }
      if (e.k === 'land') { this.shake = 0.35; this.burst(p.x, p.y - 0.8, p.z, 16, [0xcfc6b8], 4, 0.5, 0.5); }
      if (e.k === 'shield' || e.k === 'magnet' || e.k === 'boost') this.burst(p.x, p.y, p.z, 24, [0x57dcff, 0x3dffa2, 0xffffff], 6, 0.6, 1);
      if (e.k === 'finish') for (let i = 0; i < 4; i++) { const q = ride.track.place(ride.s + 6 + i * 6, (i - 1.5) * 3, 5); this.burst(q.x, q.y, q.z, 70, [0xff4d6d, 0xffd02e, 0x36d6ff, 0x3dffa2, 0xffffff], 8, 3.2, 3); }
    }

    render(ride, dt, opts) {
      this.t += dt; const T = ride.track, o = this.o, live = ride.status === 'ride', downP = ride.down > 0 ? 1 - ride.down / 1.5 : 0;
      // bike
      T.place(ride.s, ride.d, ride.h, o);
      const k = T.curv(ride.s), want = ride.down > 0 ? 0 : clamp(ride.vl * 0.045 + k * ride.v * 0.55, -0.72, 0.72);
      this.lean += (want - this.lean) * Math.min(1, 9 * dt);
      const b = this.bike; b.g.position.set(o.x, o.y + 0.02, o.z);
      b.g.rotation.set(0, 0, 0); b.g.rotation.order = 'YXZ';
      b.g.rotation.y = -o.h - clamp(ride.vl * 0.02, -0.25, 0.25);
      b.g.rotation.x = Math.atan(T.slope(ride.s)) + (ride.h > 0 ? clamp(ride.vh * 0.035, -0.2, 0.3) : ride.brake && live ? -0.04 : 0);
      b.g.rotation.z = -this.lean;
      if (ride.down > 0) { const f = Math.min(1, downP * 3), up = smooth(0.75, 1, downP); b.g.rotation.z = (f - up) * 1.45; b.g.rotation.y += (f - up) * 1.1; }
      b.rider.rotation.z = -this.lean * 0.3; b.rider.position.x = this.lean * 0.14; b.front.rotation.y = -clamp(ride.steer * 0.12, -0.15, 0.15);
      b.rear.rotation.x -= (ride.v * dt) / 0.4; b.fw.rotation.x = b.rear.rotation.x;
      b.g.visible = !(ride.safe > 0 && Math.floor(this.t * 12) % 2);
      this.flames.forEach((f) => { f.visible = ride.boost > 0; f.scale.set(1, 0.8 + Math.random() * 0.7, 1); });
      this.bubble.visible = ride.shield; if (ride.shield) { this.bubble.position.set(o.x, o.y + 1.1, o.z); this.wire.rotation.y = this.t; }
      const g = T.place(ride.s, ride.d, 0.06, this.p2); this.shadow.position.set(g.x, g.y, g.z); this.shadow.rotation.set(-Math.PI / 2, -g.h, 0, 'YXZ'); this.shadow.scale.setScalar(1 / (1 + ride.h * 0.25));
      // dust and skid smoke
      if (live && ride.down <= 0 && ride.h <= 0 && (ride.off || ride.slip > 0 || (ride.brake && ride.v > 14)) && Math.random() < 0.6) { const q = T.place(ride.s - 1, ride.d, 0.2); this.burst(q.x, q.y, q.z, 2, ride.off ? [0xb9a07a, 0x9c8a63] : [0xe6e6e6], 1.6, 0.6, 0.6); }

      // items
      for (const it of ride.items) {
        const gap = it.at - ride.s; if (gap > 260) break;
        let m = this.pool.get(it.id); const vis = !it.gone && gap > -14 && gap < 250;
        if (!vis) { if (m) { m.visible = false; this.pool.delete(it.id); (this.free[it.kind] = this.free[it.kind] || []).push(m); } continue; }
        if (!m) { m = (this.free[it.kind] || []).pop() || this.itemMesh(it.kind); if (!m.parent) this.scene.add(m); m.visible = true; m.rotation.set(0, 0, 0, 'YXZ'); this.pool.set(it.id, m); }
        const F = FLOAT[it.kind], q = T.place(it.at, it.x, (it.h || 0) + (F ? F + Math.sin(this.t * 2.5 + it.ph) * 0.12 : 0), this.p2);
        const K = TR.KINDS[it.kind]; let y = q.y;
        if (SPIN[it.kind]) m.rotation.y = this.t * SPIN[it.kind] + it.ph;
        else {
          m.rotation.y = -q.h; m.rotation.x = K.pad || K.slick || K.move === 'car' ? Math.atan(T.slope(it.at)) : 0; if (K.pad) m.rotation.z = -T.bank(it.at);
          const mv = K.move === 'slide' ? Math.cos(ride.clock * K.w + it.ph) : 0;
          if (it.kind === 'boulder') { y += 1.1; m.rotation.z = -it.x / 1.1; } else if (it.kind === 'tumbleweed') { y += 0.8 + Math.abs(Math.sin(ride.clock * 3 + it.ph)) * 0.6; m.rotation.z = -it.x / 0.7; }
          else if (it.kind === 'ball') { y += 0.8 + Math.abs(Math.sin(ride.clock * 3.2 + it.ph)) * 1.0; m.rotation.z = -it.x / 0.8; }
          else if (it.kind === 'goat' || it.kind === 'camel') { m.rotation.y = -q.h + (mv >= 0 ? 0 : Math.PI); y += Math.abs(Math.sin(ride.clock * 7)) * 0.1; }
          else if (it.kind === 'crab') y += Math.abs(Math.sin(ride.clock * 11)) * 0.1; else if (it.kind === 'drone') { y += Math.sin(ride.clock * 4) * 0.12; m.rotation.z = -mv * 0.3; }
        }
        m.position.set(q.x, y, q.z);
      }

      // camera behind the bike
      this.camD += (ride.d * 0.82 - this.camD) * Math.min(1, 6 * dt);
      const fast = clamp((ride.v - 20) / 26, 0, 1), back = 6.6 + fast * 0.9, c = this.cam;
      const cp = T.place(Math.max(0, ride.s - back), this.camD, 2.75 + ride.h * 0.55, this.p2), cx = cp.x, cy = cp.y, cz = cp.z;
      const la = T.place(ride.s + 11, this.camD * 0.8 + ride.d * 0.1, 1.1 + ride.h * 0.6, this.p2);
      this.shake = Math.max(0, this.shake - dt * 2.2); const sh = this.shake * this.shake * 0.5;
      c.position.set(cx + (Math.random() - 0.5) * sh, cy + (Math.random() - 0.5) * sh, cz + (Math.random() - 0.5) * sh);
      if (opts && opts.orbit) { const a = this.t * 0.35; const q = T.place(ride.s, ride.d, 1, this.p2); c.position.set(q.x + Math.sin(a - q.h) * 5.5, q.y + 1.3, q.z + Math.cos(a - q.h) * 5.5); la.x = q.x; la.y = q.y; la.z = q.z; }
      c.up.set(0, 1, 0); c.lookAt(la.x, la.y, la.z); if (!(opts && opts.orbit)) c.rotateZ(-this.lean * 0.16);
      this.fov += ((ride.boost > 0 ? 80 : 60 + fast * 10) - this.fov) * Math.min(1, 4 * dt); if (Math.abs(c.fov - this.fov) > 0.05) { c.fov = this.fov; c.updateProjectionMatrix(); }
      const sp = this.world.th.sunPos; this.sun.position.set(cx + sp[0] * 50, cy + sp[1] * 50, cz + sp[2] * 50 + 60); this.sun.target.position.set(cx, cy, cz);

      // particles + weather
      for (let i = 0; i < this.pn; i++) if (this.pl[i] > 0) { this.pl[i] -= dt; const j = i * 3; this.pv[j + 1] -= 7 * dt; this.pp[j] += this.pv[j] * dt; this.pp[j + 1] += this.pv[j + 1] * dt; this.pp[j + 2] += this.pv[j + 2] * dt; if (this.pl[i] <= 0) this.pp[j + 1] = -9999; }
      this.pts.geometry.attributes.position.needsUpdate = true; this.pts.geometry.attributes.color.needsUpdate = true;
      if (this.rain) { const A = this.rain.geometry.attributes.position, a = A.array, w = 22, st = this.rainStep * 3; for (let i = 0; i < a.length; i += st) { let y = a[i + 1] - this.rainV * dt, x = a[i], z = a[i + 2]; if (y < cy - 4) y += 16; if (y > cy + 12) y -= 16; while (x - cx > w) x -= 44; while (x - cx < -w) x += 44; while (z - cz > w) z -= 44; while (z - cz < -w) z += 44; if (st === 3 && Math.hypot(x - cx, y - cy, z - cz) < 4) y += 8; a[i] = x; a[i + 1] = y; a[i + 2] = z; if (st === 6) { a[i + 3] = x; a[i + 4] = y + 0.7; a[i + 5] = z; } } A.needsUpdate = true; }
      this.world.view(ride.s, c, this.quality > 1 ? 3 : 4);
      this.renderer.render(this.scene, c);
      // drop resolution if the TV cannot keep up
      this.ms += (dt * 1000 - this.ms) * 0.03; if (++this.frames > 150 && this.ms > 23 && this.quality < 3 && !(opts && opts.fixed)) { this.quality++; this.frames = 0; this.ms = 16; this.resize(); }
    }
  }

  window.BRScene = { Stage, THEMES };
})();
