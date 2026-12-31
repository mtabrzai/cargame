'use strict';
// The connection between the phone and the TV. No page code in here, so the tests can run this exact
// file over a deliberately bad network (test/smoke.js).
(function (root) {
  const T = {
    ping: 500,      // the phone asks "still there?" this often
    dead: 1500,     // no answer for this long: the link is gone, even if nobody said so
    knock: 400,     // looking for the TV again: a new attempt this often, without waiting for the old ones to fail
    attempt: 1500,  // and each one gets this long
    away: 20000,    // phone put away for this long: stop talking to the TV
    tap: 5000,      // a button pressed while reconnecting still counts for this long
    quiet: 700,     // TV: this long without steering, and the ride pauses
  };
  const now = () => (root.performance || Date).now();

  // ---------- phone side ----------
  // state: idle | joining | on | lost (had it, getting it back) | wait (TV app not open yet) | code (needs the code)
  class PhoneLink {
    // o: { base: 'http://192.168.1.5:8080', id, change(state), message(m), hidden?(), WebSocket?, fetch? }
    constructor(o) {
      this.o = o; this.WS = o.WebSocket || root.WebSocket; this.get = o.fetch || ((...a) => root.fetch(...a));
      this.hidden = o.hidden || (() => false); this.awayAt = 0;
      this.state = 'idle'; this.since = now(); this.code = null; this.codes = []; this.why = '';
      this.ws = null; this.turn = 0; this.held = null; this.seen = 0; this.beat = 0; this.times = [];
    }

    join(codes) { this.codes = codes.slice(); this.why = ''; this.set('joining'); this.seek(); }
    stop() { this.turn++; clearTimeout(this.timer); this.drop(); this.set('idle'); }
    set(s) { if (this.state !== s) { this.state = s; this.since = now(); } this.o.change(s); }
    raw(m) { if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(m)); }

    // Buttons must never get lost. Steering is only worth sending while it is fresh.
    press(a, n) { const m = { t: 'a', a, n }; if (this.state === 'on') this.raw(m); else this.held = { m, at: now() }; }
    steer(x, b) {
      if (this.state !== 'on' || !this.ws || this.ws.readyState !== 1 || this.ws.bufferedAmount > 300) return false;
      this.ws.send(`{"t":"i","x":${x},"b":${b}}`); return true;
    }

    // Knock with small plain requests first: browsers hold back WebSockets to an address that keeps failing, but not requests
    seek(ms) {
      const turn = ++this.turn; this.drop(); clearTimeout(this.timer);
      const knock = () => {
        if (turn !== this.turn) return;
        this.timer = setTimeout(knock, now() - this.since > 60000 ? T.knock * 5 : T.knock);
        if (this.hidden()) return;                             // phone put away: save its battery, check() starts again at once
        const stop = new AbortController(), limit = setTimeout(() => stop.abort(), T.attempt), done = () => clearTimeout(limit);
        this.get(this.o.base + '/healthz', { cache: 'no-store', signal: stop.signal }).then((r) => { done(); if (r.ok && turn === this.turn) this.enter(); }, done);
      };
      if (ms) this.timer = setTimeout(knock, ms); else knock();
    }
    enter() {
      const turn = ++this.turn, again = () => { if (turn === this.turn) this.seek(200); };
      clearTimeout(this.timer); this.timer = setTimeout(again, T.attempt);
      const ws = this.ws = new this.WS(this.o.base.replace(/^http/, 'ws') + '/ws');
      ws.onopen = () => ws.send(JSON.stringify({ t: 'hello', role: 'remote', room: this.codes[0], id: this.o.id }));
      ws.onmessage = (ev) => { if (this.ws === ws) this.got(ev.data); };
      ws.onerror = () => {};
      ws.onclose = () => { if (this.ws !== ws) return; this.ws = null; if (this.state === 'on') this.lost(); else again(); };
    }
    drop() { const ws = this.ws; this.ws = null; clearInterval(this.pinger); if (ws) { try { ws.close(); } catch (e) { /* already gone */ } } }
    lost() { this.times = []; this.drop(); this.set('lost'); this.seek(); }

    got(data) {
      let m; try { m = JSON.parse(data); } catch (e) { return; }
      this.seen = now();
      if (m.t === 'q') { this.times.push(this.seen - m.n); if (this.times.length > 9) this.times.shift(); }
      else if (m.t === 'welcome') {
        clearTimeout(this.timer); this.code = m.room; this.codes = [m.room]; this.why = ''; this.beat = this.seen;
        clearInterval(this.pinger); this.pinger = setInterval(() => this.ping(), T.ping);
        this.set('on'); this.ping(); this.o.message(m);
        const h = this.held; this.held = null; if (h && now() - h.at < T.tap) this.raw(h.m);
      } else if (m.t === 'err') {
        if (m.why === 'wait') { this.set('wait'); this.seek(500); return; }   // the TV app is only just opening
        const had = this.code; this.codes.shift(); this.why = m.msg || '';
        if (this.codes.length) { this.seek(); return; }
        this.turn++; clearTimeout(this.timer); this.drop(); this.code = null; this.held = null; this.renewed = !!had; this.set('code');
      } else this.o.message(m);
    }

    ping() {
      const t = now(), slept = t - this.beat > T.ping * 3; this.beat = t;
      this.awayAt = this.hidden() ? this.awayAt || t : 0;
      if (this.awayAt && t - this.awayAt > T.away) return;     // put away for a while: let the TV drop us, coming back takes a blink
      if (slept) this.seen = t - T.dead + 700;                 // the phone was asleep: ask first, judge after 0.7 s
      else if (t - this.seen > T.dead) { this.lost(); return; }
      this.raw({ t: 'p', n: Math.round(t * 10) / 10 });
    }
    // The page came back to the front, or the phone says Wi-Fi is back: do not wait for the next timer
    check() {
      if (this.state === 'on') { this.beat = 0; this.ping(); } else if (this.state === 'lost' || this.state === 'wait' || this.state === 'joining') this.seek();
    }
    // Round trip in ms: usual and worst of the last few seconds
    signal() {
      if (this.state !== 'on' || !this.times.length) return null;
      const a = this.times.slice().sort((p, q) => p - q), ms = a[Math.floor(a.length / 2)], worst = a[a.length - 1];
      return { ms: Math.round(ms), worst: Math.round(worst), level: ms < 45 && worst < 160 ? 'good' : ms < 110 && worst < 400 ? 'fair' : 'weak' };
    }
  }

  // ---------- TV side ----------
  // Which phone is steering, and is it still there?
  class Cockpit {
    constructor() { this.phones = []; this.driver = null; this.heardAt = 0; }
    here() { return !!this.driver && this.phones.indexOf(this.driver) >= 0; }
    set(ids) { const was = this.here(); this.phones = ids; const is = this.here(); if (is && !was) this.fresh(); return is === was ? '' : is ? 'back' : 'gone'; }
    take(id) { this.driver = id || null; this.fresh(); }
    fresh() { this.heardAt = now() + 1000; }                  // a phone that is only just starting gets a second more
    hear(id) { if (!this.driver) this.driver = id; if (id !== this.driver) return false; this.heardAt = Math.max(this.heardAt, now()); return true; }
    // busy: how long the TV was just too busy to listen (ms). What the phone said meanwhile may still be waiting in line
    quiet(busy) { return !!this.driver && now() - this.heardAt > Math.max(T.quiet, T.quiet - 200 + (busy || 0)); }
  }

  const api = { T, PhoneLink, Cockpit };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.BRLink = api;
})(typeof self !== 'undefined' ? self : globalThis);
