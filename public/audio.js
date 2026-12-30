'use strict';
// All sound is synthesised, so there are no audio files to load. Plays on the TV.
(function () {
  const SONGS = {                                             // semitones from the root, one note per half beat
    mountain: { root: 98, bpm: 126, wave: 'triangle', bass: [0, 0, 7, 0, 5, 5, 3, 7], lead: [12, 0, 15, 17, 0, 19, 17, 15, 12, 0, 10, 12, 0, 7, 10, 0] },
    neon: { root: 82, bpm: 118, wave: 'sawtooth', bass: [0, 0, 0, 0, -4, -4, 3, -2], lead: [0, 12, 0, 15, 0, 19, 0, 15, 0, 12, 0, 10, 0, 7, 10, 0] },
    desert: { root: 87, bpm: 112, wave: 'triangle', bass: [0, 0, 1, 0, 0, 5, 4, 1], lead: [12, 13, 16, 0, 13, 12, 0, 0, 7, 8, 0, 12, 8, 7, 0, 0] },
    coast: { root: 110, bpm: 132, wave: 'square', bass: [0, 7, 4, 7, 5, 9, 7, 7], lead: [12, 0, 16, 0, 19, 16, 0, 14, 12, 0, 9, 0, 12, 14, 0, 0] },
  };
  class Sound {
    constructor() { this.muted = false; this.song = null; this.step = 0; this.next = 0; }
    get ready() { return !!this.ctx && this.ctx.state === 'running'; }
    unlock() {
      if (!this.ctx) {
        const C = window.AudioContext || window.webkitAudioContext; if (!C) return;
        const c = this.ctx = new C();
        this.master = c.createGain(); this.master.gain.value = this.muted ? 0 : 0.8;
        const comp = c.createDynamicsCompressor(); this.master.connect(comp); comp.connect(c.destination);
        this.music = this.gain(0.16); this.fx = this.gain(0.6);
        const buf = c.createBuffer(1, c.sampleRate, c.sampleRate), d = buf.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
        this.noiseBuf = buf;
        // engine: two detuned saws through a low-pass that opens with speed
        this.eng = this.gain(0); this.engF = c.createBiquadFilter(); this.engF.type = 'lowpass'; this.engF.frequency.value = 400; this.engF.connect(this.eng);
        this.osc = ['sawtooth', 'square'].map((t, i) => { const o = c.createOscillator(), g = c.createGain(); o.type = t; o.frequency.value = 50; g.gain.value = i ? 0.35 : 0.6; o.connect(g); g.connect(this.engF); o.start(); return o; });
        this.wind = this.loop(700, 'bandpass'); this.skid = this.loop(2100, 'bandpass', 4); this.rumble = this.loop(130, 'lowpass');
        setInterval(() => this.sequence(), 60);
      }
      if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
    }
    gain(v, to) { const g = this.ctx.createGain(); g.gain.value = v; g.connect(to || this.master); return g; }
    loop(freq, type, q) { const c = this.ctx, s = c.createBufferSource(), f = c.createBiquadFilter(), g = this.gain(0); s.buffer = this.noiseBuf; s.loop = true; f.type = type; f.frequency.value = freq; f.Q.value = q || 0.7; s.connect(f); f.connect(g); s.start(); return { g, f }; }
    setMuted(m) { this.muted = m; if (this.ctx) this.master.gain.setTargetAtTime(m ? 0 : 0.8, this.ctx.currentTime, 0.03); }
    note(freq, at, len, type, vol, to, slide) {
      const c = this.ctx, o = c.createOscillator(), g = c.createGain(); o.type = type; o.frequency.setValueAtTime(freq, at); if (slide) o.frequency.exponentialRampToValueAtTime(slide, at + len);
      g.gain.setValueAtTime(0.0001, at); g.gain.exponentialRampToValueAtTime(vol, at + 0.012); g.gain.exponentialRampToValueAtTime(0.0001, at + len); o.connect(g); g.connect(to || this.fx); o.start(at); o.stop(at + len + 0.03);
    }
    hit(at, len, freq, vol, to, type) {
      const c = this.ctx, s = c.createBufferSource(), f = c.createBiquadFilter(), g = c.createGain(); s.buffer = this.noiseBuf; f.type = type || 'lowpass'; f.frequency.value = freq;
      g.gain.setValueAtTime(vol, at); g.gain.exponentialRampToValueAtTime(0.0001, at + len); s.connect(f); f.connect(g); g.connect(to || this.fx); s.start(at, Math.random() * 0.5); s.stop(at + len + 0.02);
    }
    playSong(id) { if (this.song !== id) { this.song = id; this.step = 0; this.next = 0; } }
    sequence() {
      if (!this.ready || !this.song || this.muted) { this.next = 0; return; }
      const S = SONGS[this.song], c = this.ctx, d = 60 / S.bpm / 2; if (!this.next || this.next < c.currentTime) this.next = c.currentTime + 0.05;
      while (this.next < c.currentTime + 0.2) {
        const i = this.step++, t = this.next, f = (n) => S.root * Math.pow(2, n / 12), bar = Math.floor(i / 16) % 4;
        this.note(f(S.bass[Math.floor(i / 2) % 8] - 12 + (i % 2 ? 12 : 0)), t, d * 0.9, 'triangle', 0.9, this.music);
        const l = S.lead[i % 16]; if (l && bar !== 3) this.note(f(l + (bar === 2 ? 5 : 0) + 12), t, d * 1.5, S.wave, S.wave === 'triangle' ? 0.55 : 0.22, this.music);
        if (i % 4 === 0) this.note(130, t, 0.16, 'sine', 1.3, this.music, 42); if (i % 8 === 4) this.hit(t, 0.14, 1800, 0.55, this.music, 'highpass'); if (i % 2) this.hit(t, 0.04, 7000, 0.3, this.music, 'highpass');
        this.next += d;
      }
    }
    ride(r, active) {                                         // continuous sounds, called every frame
      if (!this.ready) return;
      const t = this.ctx.currentTime, set = (p, v) => p.setTargetAtTime(v, t, 0.06), v = r.v, go = active && r.status === 'ride' && r.down <= 0;
      const gear = Math.min(4, Math.floor(v / 9)), rev = 48 + ((v - gear * 9) / 9) * 38 + gear * 13 + (r.boost > 0 ? 26 : 0) + (r.h > 0 ? 30 : 0);
      set(this.osc[0].frequency, rev); set(this.osc[1].frequency, rev * 0.505); set(this.engF.frequency, 260 + v * 26 + (r.boost > 0 ? 900 : 0));
      set(this.eng.gain, active && r.status !== 'finish' ? (go ? 0.17 : 0.09) : 0); set(this.wind.g.gain, go ? Math.min(0.2, (v / 46) * 0.17) : 0); set(this.wind.f.frequency, 350 + v * 22);
      set(this.skid.g.gain, go && r.h <= 0 && ((r.brake && v > 12) || r.slip > 0 || Math.abs(r.vl) > 8.5) ? 0.16 : 0); set(this.rumble.g.gain, go && r.off ? 0.5 : 0);
    }
    event(e) {
      if (!this.ready) return; const t = this.ctx.currentTime + 0.005, N = (...a) => this.note(...a);
      switch (e.k) {
        case 'tick': N(440, t, 0.2, 'square', 0.25); break;
        case 'go': N(880, t, 0.55, 'square', 0.28); N(1320, t, 0.55, 'triangle', 0.3); break;
        case 'coin': N(988, t, 0.09, 'square', 0.13); N(1319, t + 0.07, 0.22, 'square', 0.13); break;
        case 'shield': case 'magnet': [523, 659, 784, 1047].forEach((f, i) => N(f, t + i * 0.06, 0.2, 'triangle', 0.4)); break;
        case 'boost': this.hit(t, 0.9, 1400, 0.6, this.fx, 'bandpass'); N(160, t, 0.8, 'sawtooth', 0.25, this.fx, 900); break;
        case 'ramp': N(260, t, 0.35, 'sine', 0.5, this.fx, 760); break;
        case 'land': this.hit(t, 0.18, 300, 0.9); break;
        case 'slip': N(900, t, 0.5, 'sine', 0.3, this.fx, 260); break;
        case 'scrape': this.hit(t, 0.3, 2600, 0.5, this.fx, 'bandpass'); break;
        case 'block': N(700, t, 0.4, 'triangle', 0.5, this.fx, 180); this.hit(t, 0.3, 3000, 0.4); break;
        case 'crash': this.hit(t, 0.7, 900, 1.3); N(150, t, 0.5, 'sawtooth', 0.5, this.fx, 40); this.hit(t + 0.1, 0.4, 4000, 0.35, this.fx, 'highpass'); break;
        case 'finish': [523, 659, 784, 1047, 784, 1047].forEach((f, i) => { N(f, t + i * 0.13, i === 5 ? 0.9 : 0.2, 'square', 0.2); N(f / 2, t + i * 0.13, i === 5 ? 0.9 : 0.2, 'triangle', 0.35); }); break;
        case 'pick': N(660, t, 0.08, 'triangle', 0.35); break;
      }
    }
  }
  window.BRSound = Sound;
})();
