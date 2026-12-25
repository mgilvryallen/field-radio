/* Field Radio: the sound. A drone bed from the drone generator's engine, plus wind, water, rain,
   a wandering fiddle-ish tune and bird calls, all following the current score from nature.js. */
(function (root) {
  'use strict';
  const D = root.Drone || require('./engine.js');
  const N = root.Nature || require('./nature.js');
  const clamp = N.clamp;

  // The drone generator's settings, made from a score: one voice per open string
  function droneState(s, volume) {
    const voices = D.voicesFromTuning(s.tuning).map((v, i, all) => {
      const dark = 1 - s.bright;
      v.sound = s.phase === 'night' ? (i === 0 ? 'hum' : 'organ') : s.rainAmt > 0.4 ? 'reed' : i === all.length - 1 && s.bright > 0.6 ? 'choir' : 'bowed';
      const lo = 1.5 + s.bright * 5 + i * 0.8, hi = lo + 2 + s.windAmt * 6;
      v.tone = [Math.round(lo * 2) / 2, Math.min(24, Math.round(hi * 2) / 2)];
      v.level = [round2(v.level[0] * (0.7 + dark * 0.3)), round2(v.level[1] * (0.75 + s.windAmt * 0.25))];
      v.beat = [round2(1 + s.windAmt * 2), round2(3 + s.windAmt * 8 + s.gustAmt * 4)];
      // a string steps to a neighbour now and then when the wind is up
      if (i > 0) { v.alts = D.NOTES[(D.pc(s.key) + (s.scale[1] || 2)) % 12]; v.chance = round2(0.05 + s.windAmt * 0.25); }
      return v;
    });
    return {
      globals: { ref: 440, key: s.key, intonation: 'just', tuning: s.tuningId, volume: volume, motion: s.motion, pace: s.pace, room: s.room },
      voices
    };
  }
  const round2 = x => Math.round(x * 100) / 100;

  class FieldRadio {
    constructor(opts) {
      opts = opts || {};
      this.onEvent = opts.onEvent || function () {};
      this.rng = opts.rng || Math.random;
      this.volume = 0.7;
      this.s = null;
      this.state = null;
      this.timers = new Set();
      this.drone = new D.DroneEngine(() => this.state);
      this.running = false;
    }
    get ctx() { return this.drone.ctx; }
    setScore(s) {
      const first = !this.s;
      const changedTuning = !first && (this.s.tuningId !== s.tuningId || this.s.phase !== s.phase || (this.s.rainAmt > 0.4) !== (s.rainAmt > 0.4) || (this.s.bright > 0.6) !== (s.bright > 0.6));
      this.s = s;
      const next = droneState(s, this.volume);
      // keep voice ids when the strings are the same, so the drone glides instead of restarting
      if (this.state && !changedTuning && this.state.voices.length === next.voices.length) next.voices.forEach((v, i) => { v.id = this.state.voices[i].id; });
      this.state = next;
      if (this.running) { this.drone.applyGlobals(1.5); this.drone.sync(); this._layers(3); }
    }
    setVolume(v) {
      this.volume = clamp(v, 0, 1);
      if (this.state) { this.state.globals.volume = this.volume; if (this.running) this.drone.applyGlobals(0.2); }
    }
    async start() {
      if (!this.state) throw new Error('No score yet');
      const p = this.drone.start();       // makes the AudioContext and the shared bus
      this.running = true;
      if (!this.built) this._build();
      this._layers(2);
      this._later('motif', 4 + this.rng() * 6, () => this._motif());
      this._later('bird', 2 + this.rng() * 5, () => this._bird());
      this._later('gust', 3, () => this._gust());
      this._later('drop', 1, () => this._drop());
      await p;
    }
    stop(fade) {
      this.running = false;
      for (const t of this.timers) clearTimeout(t);
      this.timers.clear();
      if (!this.ctx) return;
      this.drone.stop(fade);
      const t = this.ctx.currentTime;
      for (const g of [this.windG, this.waterG, this.rainG]) if (g) { g.gain.cancelScheduledValues(t); g.gain.setTargetAtTime(0, t, (fade || 0.8) / 3); }
    }
    fadeOut(sec, done) {
      if (!this.running) return;
      for (const t of this.timers) clearTimeout(t);
      this.timers.clear();
      this.drone.fadeOut(sec, () => { this.stop(0.05); if (done) done(); });
    }

    _later(name, sec, fn) {
      if (!this.running) return;
      const id = setTimeout(() => { this.timers.delete(id); if (this.running) fn(); }, Math.max(0.05, sec) * 1000);
      this.timers.add(id);
    }
    _noise(sec) {
      const ctx = this.ctx, len = Math.floor(ctx.sampleRate * sec), buf = ctx.createBuffer(1, len, ctx.sampleRate), d = buf.getChannelData(0);
      let b = 0;
      for (let i = 0; i < len; i++) { const w = Math.random() * 2 - 1; b = 0.97 * b + 0.03 * w; d[i] = w * 0.6 + b * 3; }   // a little pinker than white
      return buf;
    }
    _loop(buf) { const s = this.ctx.createBufferSource(); s.buffer = buf; s.loop = true; s.start(); return s; }
    // Wind, water and rain beds, all into the drone engine's bus (so they share its room and compressor)
    _build() {
      const ctx = this.ctx, out = this.drone.master, buf = this._noise(6);
      // wind: noise through a moving band, panned slowly
      this.windF = ctx.createBiquadFilter(); this.windF.type = 'bandpass'; this.windF.Q.value = 1.4; this.windF.frequency.value = 500;
      this.windG = ctx.createGain(); this.windG.gain.value = 0;
      this.windP = ctx.createStereoPanner ? ctx.createStereoPanner() : null;
      this._loop(buf).connect(this.windF); this.windF.connect(this.windG);
      if (this.windP) { this.windG.connect(this.windP); this.windP.connect(out); } else this.windG.connect(out);
      // water: low rushing noise with a babble (fast wobble on a second band)
      this.waterF = ctx.createBiquadFilter(); this.waterF.type = 'lowpass'; this.waterF.frequency.value = 700; this.waterF.Q.value = 0.5;
      this.babF = ctx.createBiquadFilter(); this.babF.type = 'bandpass'; this.babF.frequency.value = 1100; this.babF.Q.value = 3;
      this.babG = ctx.createGain(); this.babG.gain.value = 0.4;
      this.babLfo = ctx.createOscillator(); this.babLfo.frequency.value = 5.5;
      this.babDepth = ctx.createGain(); this.babDepth.gain.value = 0.35;
      this.babLfo.connect(this.babDepth); this.babDepth.connect(this.babG.gain); this.babLfo.start();
      this.waterG = ctx.createGain(); this.waterG.gain.value = 0;
      const w = this._loop(buf); w.connect(this.waterF); w.connect(this.babF);
      this.babF.connect(this.babG); this.babG.connect(this.waterG); this.waterF.connect(this.waterG); this.waterG.connect(out);
      // rain: bright hiss
      this.rainF = ctx.createBiquadFilter(); this.rainF.type = 'highpass'; this.rainF.frequency.value = 3200;
      this.rainG = ctx.createGain(); this.rainG.gain.value = 0;
      this._loop(buf).connect(this.rainF); this.rainF.connect(this.rainG); this.rainG.connect(out);
      // the tune and the birds have their own gains
      this.tuneG = ctx.createGain(); this.tuneG.gain.value = 0.9; this.tuneG.connect(out);
      this.birdG = ctx.createGain(); this.birdG.gain.value = 0.5; this.birdG.connect(out);
      this.built = true;
    }
    _layers(tc) {
      if (!this.built || !this.running) return;
      const s = this.s, t = this.ctx.currentTime;
      this.windG.gain.setTargetAtTime(0.02 + s.windAmt ** 1.5 * 0.22, t, tc);
      this.windF.frequency.setTargetAtTime(280 + s.windAmt * 900, t, tc);
      this.waterG.gain.setTargetAtTime(s.waterAmt * 0.16 + s.rainAmt * 0.03, t, tc);
      this.waterF.frequency.setTargetAtTime(400 + s.waterAmt * 900, t, tc);
      this.babLfo.frequency.setTargetAtTime(3 + s.waterAmt * 6, t, tc);
      this.rainG.gain.setTargetAtTime(s.rainAmt * 0.09, t, tc);
      this.tuneG.gain.setTargetAtTime(0.55 + s.intensity * 0.45, t, tc);
    }
    // A gust: the wind band swells and brightens, and sweeps across, more often and harder when gusty
    _gust() {
      const s = this.s, ctx = this.ctx, t = ctx.currentTime;
      const amt = s.windAmt * (0.4 + this.rng() * 0.6) + s.gustAmt * this.rng() * 0.8;
      const up = 0.8 + this.rng() * 2, down = 1.5 + this.rng() * 4;
      const base = 0.02 + s.windAmt ** 1.5 * 0.22;
      if (amt > 0.05) {
        this.windG.gain.setTargetAtTime(base + amt * 0.18, t, up / 3);
        this.windG.gain.setTargetAtTime(base, t + up, down / 3);
        this.windF.frequency.setTargetAtTime(300 + s.windAmt * 900 + amt * 900, t, up / 3);
        this.windF.frequency.setTargetAtTime(280 + s.windAmt * 900, t + up, down / 3);
        if (this.windP) this.windP.pan.setTargetAtTime((this.rng() * 2 - 1) * 0.7, t, up);
        this.onEvent({ type: 'gust', amt });
      }
      this._later('gust', up + down + (2 + this.rng() * 10) * (1.4 - s.gustAmt - s.windAmt * 0.4), () => this._gust());
    }
    // Single drops: short plinks above the hiss when it's raining
    _drop() {
      const s = this.s;
      if (s.rainAmt > 0.02) {
        const ctx = this.ctx, t = ctx.currentTime + 0.02, o = ctx.createOscillator(), g = ctx.createGain();
        o.frequency.setValueAtTime(1800 + this.rng() * 2600, t);
        o.frequency.linearRampToValueAtTime(900 + this.rng() * 400, t + 0.05);
        g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.03 + s.rainAmt * 0.05, t + 0.003); g.gain.setTargetAtTime(0, t + 0.004, 0.02);
        o.connect(g); g.connect(this.drone.master);
        o.start(t); o.stop(t + 0.15);
        this.onEvent({ type: 'drop' });
      }
      this._later('drop', s.rainAmt > 0.02 ? (0.05 + this.rng() * 0.6) / (0.3 + s.rainAmt * 2) : 3, () => this._drop());
    }
    // A phrase of the wandering tune: a bowed voice with a slow bow and late vibrato
    _motif() {
      const s = this.s, ctx = this.ctx;
      const notes = N.phrase(s, this.rng);
      const beat = 60 / (52 + s.density * 40 + s.windAmt * 10);
      let t = ctx.currentTime + 0.1;
      const o = ctx.createOscillator(), f = ctx.createBiquadFilter(), g = ctx.createGain(), vib = ctx.createOscillator(), vg = ctx.createGain();
      o.setPeriodicWave(this.drone._wave('bowed'));
      f.type = 'lowpass'; f.Q.value = 0.8; f.frequency.value = 1200 + s.bright * 2400;
      vib.frequency.value = 5.2 + this.rng(); vg.gain.value = 0;
      vib.connect(vg); vg.connect(o.detune);
      const pan = ctx.createStereoPanner ? ctx.createStereoPanner() : null;
      o.connect(f); f.connect(g);
      if (pan) { pan.pan.value = (this.rng() * 2 - 1) * 0.35; g.connect(pan); pan.connect(this.tuneG); } else g.connect(this.tuneG);
      g.gain.setValueAtTime(0, t);
      const g0 = this.state.globals;
      for (const n of notes) {
        const d = n.beats * beat, freq = D.hz(n.midi, g0), lvl = 0.11 * n.vel;
        o.frequency.setTargetAtTime(freq, t, n.cut ? 0.004 : 0.025);
        if (n.cut) { g.gain.setTargetAtTime(lvl * 0.8, t, 0.01); }
        else {
          g.gain.setTargetAtTime(lvl, t, 0.06 + d * 0.08);                          // the bow
          g.gain.setTargetAtTime(lvl * 0.55, t + d * 0.7, d * 0.15);                 // easing off before the change
          vg.gain.setTargetAtTime(0, t, 0.02);
          if (d > 0.6) vg.gain.setTargetAtTime(8 + s.bright * 8, t + d * 0.35, 0.15);  // late vibrato on long notes
        }
        this.onEvent({ type: 'note', midi: n.midi, at: t, dur: d, cut: !!n.cut });
        t += d;
      }
      g.gain.setTargetAtTime(0, t, 0.5);
      o.start(); vib.start();
      o.stop(t + 3); vib.stop(t + 3);
      const next = (t - ctx.currentTime) + s.motifEvery * (0.5 + this.rng());
      this._later('motif', next, () => this._motif());
    }
    _bird() {
      const s = this.s;
      if (isFinite(s.birdEvery) && s.birds.length) {
        const b = N.pickBird(s.birds, this.rng);
        const ctx = this.ctx, call = N.birdCall(b.name, this.rng);
        let t = ctx.currentTime + 0.05;
        const pan = ctx.createStereoPanner ? ctx.createStereoPanner() : null, far = 0.3 + this.rng() * 0.7;
        const g = ctx.createGain(); g.gain.value = 0;
        const o = ctx.createOscillator(); o.type = 'sine';
        if (pan) { pan.pan.value = (this.rng() * 2 - 1) * 0.9; g.connect(pan); pan.connect(this.birdG); } else g.connect(this.birdG);
        o.connect(g);
        // rough calls (crows, jays) get a buzzy wobble
        let wob = null;
        if (call[0].rough) { wob = ctx.createOscillator(); wob.frequency.value = 70 + this.rng() * 40; const wg = ctx.createGain(); wg.gain.value = 300; wob.connect(wg); wg.connect(o.frequency); wob.start(); }
        const reps = 1 + (this.rng() < 0.4 ? 1 : 0);
        for (let r = 0; r < reps; r++) {
          for (const c of call) {
            o.frequency.setValueAtTime(c.f0, t);
            o.frequency.linearRampToValueAtTime(c.f1, t + c.dur);
            g.gain.setValueAtTime(0, t);
            g.gain.linearRampToValueAtTime(0.06 * far, t + Math.min(0.015, c.dur / 3));
            g.gain.setTargetAtTime(0, t + c.dur * 0.7, c.dur * 0.15);
            t += c.dur + c.gap;
          }
          t += 0.4 + this.rng() * 0.6;
        }
        o.start(); o.stop(t + 0.3);
        if (wob) wob.stop(t + 0.3);
        this.onEvent({ type: 'bird', name: b.name, far });
      }
      const every = isFinite(s.birdEvery) ? s.birdEvery : 20;
      this._later('bird', every * (0.3 + this.rng() * 1.4), () => this._bird());
    }
  }

  const api = { FieldRadio, droneState };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Sound = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
