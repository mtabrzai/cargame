'use strict';
// Handlebar steering from the direction of gravity. Pure logic (no DOM) so it is unit-tested.
//
// How people hold the phone: landscape, upright, like watching a movie. In that pose
// deviceorientation's beta/gamma angles sit on a singularity and jump, so they must never be
// used directly. We use the "up" vector in SCREEN axes instead: rolling the phone like a
// steering wheel moves it sideways, whether the phone is upright, leaned back or nearly flat.
(function (root) {
  const RAD = Math.PI / 180;
  const CFG = { deadzone: 2, full: 30, expo: 1.25, maxNeutral: 12, calm: 2.6, quick: 0.07 };
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

  // deviceorientation angles -> up vector in device axes (x right, y top, z out of the screen, portrait)
  function upFromEuler(beta, gamma) {
    const b = beta * RAD, g = gamma * RAD;
    return [-Math.cos(b) * Math.sin(g), Math.sin(b), Math.cos(b) * Math.cos(g)];
  }

  // Up vector in device axes + screen rotation (0/90/180/270) -> degrees, right edge down = positive
  function rollDeg(ux, uy, uz, screenAngle) {
    const a = (screenAngle || 0) * RAD, c = Math.cos(a), s = Math.sin(a);
    const sx = ux * c - uy * s, sy = ux * s + uy * c;
    if (Math.hypot(sx, sy, uz) < 1e-6) return 0;
    return Math.atan2(-sx, Math.hypot(sy, uz)) / RAD;
  }

  // Degrees from neutral -> steering -1..1. Continuous at the deadzone, gentle near the middle.
  function shape(deg) {
    const m = Math.abs(deg);
    if (m <= CFG.deadzone) return 0;
    const t = clamp((m - CFG.deadzone) / (CFG.full - CFG.deadzone), 0, 1);
    return Math.sign(deg) * Math.pow(t, CFG.expo);
  }

  // Heavy smoothing when the hand is still (no wobble), light smoothing on a real turn (no lag).
  class Steering {
    constructor() { this.val = null; this.vel = 0; this.neutral = 0; this.t = 0; }
    push(deg, tMs) {
      if (!Number.isFinite(deg)) return this.steer();
      if (this.val === null) { this.val = deg; this.t = tMs; return this.steer(); }
      const dt = clamp((tMs - this.t) / 1000, 0.001, 0.2);
      this.t = tMs;
      const k = (hz) => 1 - Math.exp(-2 * Math.PI * hz * dt);
      this.vel += ((deg - this.val) / dt - this.vel) * k(1.5);
      this.val += (deg - this.val) * k(CFG.calm + CFG.quick * Math.abs(this.vel));
      return this.steer();
    }
    angle() { return this.val === null ? 0 : this.val - this.neutral; }
    steer() { return shape(this.angle()); }
    // "This is straight for me": nobody holds a phone perfectly level
    calibrate() { this.neutral = clamp(this.val || 0, -CFG.maxNeutral, CFG.maxNeutral); }
  }

  const api = { CFG, upFromEuler, rollDeg, shape, Steering };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.BRTilt = api;
})(typeof self !== 'undefined' ? self : this);
