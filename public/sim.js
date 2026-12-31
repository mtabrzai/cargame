'use strict';
// Riding physics and rules. Pure logic (no DOM), so whole rides can be tested without a TV.
(function (root) {
  const TR = typeof module !== 'undefined' && module.exports ? require('./tracks.js') : root.BRTracks;
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const P = {
    vmax: 34, vboost: 46, vbrake: 8, voff: 15, accel: 11, brake: 24, side: 11, curvePush: 0.32,
    crashS: 1.5, safeS: 2.2, gravity: 13, jump: 8, countS: 3.2, bikeW: 0.45, bikeL: 0.9,
  };

  class Ride {
    constructor(track) {
      this.track = track;
      this.items = track.items.map((i) => Object.assign({ gone: false, live: false, x: i.d, at: i.s }, i));
      this.s = 14; this.d = 0; this.v = 0; this.vl = 0; this.h = 0; this.vh = 0;
      this.steer = 0; this.brake = false; this.lean = 0; this.gentle = false;
      this.status = 'count'; this.count = P.countS; this.time = 0; this.clock = 0;
      this.coins = 0; this.crashes = 0; this.stars = 0;
      this.shield = false; this.magnet = 0; this.boost = 0; this.slip = 0; this.safe = 0; this.down = 0; this.off = false;
      this.events = [];
    }
    emit(k, data) { this.events.push(Object.assign({ k }, data)); }

    update(dt) {
      dt = Math.min(dt, 0.1);
      while (dt > 1e-6) { const h = Math.min(dt, 1 / 60); this.step(h); dt -= h; }
    }

    step(dt) {
      this.clock += dt;
      this.moveItems(dt);
      this.tip(dt);
      if (this.status === 'count') {
        const a = Math.ceil(this.count); this.count -= dt; const b = Math.ceil(this.count);
        if (this.count <= 0) { this.status = 'ride'; this.emit('go'); } else if (a !== b || this.clock <= dt) this.emit('tick', { n: b });
        return;
      }
      if (this.status === 'finish') {                         // roll out past the line
        this.v += (0 - this.v) * Math.min(1, 0.9 * dt);
        this.d += (0 - this.d) * Math.min(1, 1.5 * dt); this.vl = 0;
        this.h = Math.max(0, this.h - 8 * dt);
        this.s = Math.min(this.s + this.v * dt, this.track.total - 60);
        return;
      }
      this.time += dt;
      for (const k of ['magnet', 'boost', 'slip', 'safe']) if (this[k] > 0) this[k] = Math.max(0, this[k] - dt);
      if (this.down > 0) {                                     // fallen over: get back on, centre of the road
        this.down -= dt; this.v = 0; this.vl = 0; this.h = 0; this.vh = 0;
        if (this.down <= 0) { this.down = 0; this.d = 0; this.safe = P.safeS; this.emit('up'); }
        return;
      }

      const air = this.h > 0;
      this.off = !air && Math.abs(this.d) > TR.ROAD_HALF;
      let top = this.boost > 0 ? P.vboost : P.vmax;
      if (this.off) top = P.voff;
      if (this.brake && !air) this.v = Math.max(Math.min(this.v, P.vbrake), this.v - P.brake * dt);
      if (!(this.brake && !air) || this.v < P.vbrake) {
        if (this.v < top) this.v = Math.min(top, this.v + (this.boost > 0 ? 26 : P.accel * (1.15 - this.v / 50)) * dt);
        else this.v = Math.max(top, this.v - (this.off ? 30 : 9) * dt);
      }

      // tilt moves you sideways; bends push you to the outside, more so the faster you go
      const k = this.track.curv(this.s), grip = this.slip > 0 ? 1.2 : air ? 2.5 : 8.5;
      const push = air ? 0 : k * this.v * this.v * P.curvePush;
      const want = clamp(this.steer, -1, 1) * P.side * clamp(this.v / 18, 0.35, 1) - push;
      this.vl += (want - this.vl) * Math.min(1, grip * dt);
      this.d += this.vl * dt;
      this.s += this.v * dt;
      if (Math.abs(this.d) > TR.WALL) {
        const side = Math.sign(this.d), hard = this.vl * side;
        this.d = side * TR.WALL; if (hard > 0) this.vl = -side * 1.5;
        if (hard > 2.5) this.emit('scrape', { side });
      }
      if (air || this.vh > 0) {
        this.vh -= P.gravity * dt; this.h += this.vh * dt;
        if (this.h <= 0) { this.h = 0; this.vh = 0; this.emit('land'); }
      }
      this.collide();
      if (this.s >= this.track.L) this.finish();
    }

    // How far the bike leans on screen. It copies the phone straight away (even while waiting for GO), so it
    // feels attached to your hands; the sideways movement follows with the weight of the bike behind it.
    tip(dt) {
      const k = this.track.curv(this.s), up = this.down > 0 || this.status === 'finish';
      const want = up ? 0 : clamp(clamp(this.steer, -1, 1) * 0.5 + k * this.v * 0.3, -0.75, 0.75);
      this.lean += (want - this.lean) * (1 - Math.exp(-dt * (this.gentle ? 6 : 18)));
    }

    moveItems(dt) {
      for (const it of this.items) {
        if (it.gone) continue;
        const gap = it.at - this.s;
        if (gap < -25) { it.gone = true; continue; }
        if (gap > 260) break;
        const K = TR.KINDS[it.kind];
        if (K.move === 'slide') it.x = it.d + K.amp * Math.sin(this.clock * K.w + it.ph);
        else if (K.move === 'car' && gap < 110 && this.status === 'ride') it.at += it.v * dt;
        if (it.kind === 'coin' && this.magnet > 0 && gap < 22 && this.status === 'ride') {
          it.x += (this.d - it.x) * Math.min(1, 9 * dt); it.h += (this.h - it.h) * Math.min(1, 9 * dt);
        }
      }
    }

    collide() {
      for (const it of this.items) {
        if (it.gone) continue;
        const gap = it.at - this.s;
        if (gap > 125) break;                                  // cars can drift this far from their sorted place
        const K = TR.KINDS[it.kind];
        if (Math.abs(gap) > K.hl + P.bikeL || Math.abs(it.x - this.d) > K.hw + P.bikeW) continue;
        if (K.pick) {
          if (Math.abs(this.h - it.h) > 1.7) continue;
          it.gone = true;
          if (it.kind === 'coin') this.coins++;
          else if (it.kind === 'shield') this.shield = true;
          else this.magnet = 8;
          this.emit(it.kind, { id: it.id });
        } else if (K.pad) {
          if (this.h > 0.3 || it.used) continue;
          it.used = true;
          if (it.kind === 'boost') this.boost = 2.2; else { this.vh = P.jump; this.h = 0.01; }
          this.emit(it.kind, { id: it.id });
        } else if (K.slick) {
          if (this.h > 0.2 || it.used) continue;
          it.used = true; this.slip = 0.9; this.v *= 0.72; this.emit('slip', { id: it.id });
        } else {
          if (this.h > K.top || this.safe > 0) continue;
          it.gone = true;
          if (this.shield) { this.shield = false; this.safe = 1; this.v *= 0.8; this.emit('block', { id: it.id, kind: it.kind }); }
          else {
            this.crashes++; this.down = P.crashS; this.boost = 0; this.magnet = 0;
            this.emit('crash', { id: it.id, kind: it.kind }); return;
          }
        }
      }
    }

    finish() {
      this.status = 'finish';
      const T = this.track;
      this.onTime = this.time <= T.def.parS;
      this.rich = this.coins >= Math.ceil(T.coinTotal * 0.6);
      this.stars = 1 + (this.onTime ? 1 : 0) + (this.rich ? 1 : 0);
      this.emit('finish', { stars: this.stars, time: this.time });
    }
  }

  // Simple rider: plays the demo behind the menu and proves in tests that every track can be finished.
  function autopilot(r) {
    r.gentle = true;                                           // it twitches between lanes; do not show that
    let best = 0, bestCost = Infinity;
    for (let d = -5; d <= 5; d += 0.5) {
      let cost = Math.abs(d - r.d) * 0.25 + Math.abs(d) * 0.05;
      for (const it of r.items) {
        if (it.gone) continue;
        const gap = it.at - r.s;
        if (gap > 95) break;
        if (gap < -2) continue;
        const K = TR.KINDS[it.kind];
        const eta = gap / Math.max(8, r.v - (K.move === 'car' ? it.v : 0));
        const x = K.move === 'slide' ? it.d + K.amp * Math.sin((r.clock + eta) * K.w + it.ph) : it.x;
        const miss = Math.abs(x - d);
        if (K.pick || K.pad) { if (miss < K.hw && gap < 60) cost -= 1.2; }
        else if (miss < K.hw + 1.1) cost += 60 / (1 + eta);
        else if (gap < 14 && (x - d) * (x - r.d) < 0) cost += 30; // do not cut across it
      }
      if (cost < bestCost) { bestCost = cost; best = d; }
    }
    const k = r.track.curv(r.s + 4), hold = (k * r.v * r.v * P.curvePush) / P.side;
    r.steer = clamp(hold + (best - r.d) * 0.55 - r.vl * 0.04, -1, 1);
    r.brake = Math.abs(hold) > 0.93;
  }

  const api = { P, Ride, autopilot };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.BRSim = api;
})(typeof self !== 'undefined' ? self : this);
