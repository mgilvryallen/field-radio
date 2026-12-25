// A stand-in for the browser's AudioContext that records every scheduled value and fails on bad ones.
function makeMock(clock) {
  const problems = [];
  const params = [];
  class Param {
    constructor(name, v) { this.name = name; this._v = v; this.events = []; params.push(this); }
    get value() { return this._v; }
    set value(x) { this.check(x, 'value'); this._v = x; }
    check(x, how) { if (!Number.isFinite(x)) problems.push(`${this.name}.${how} got ${x}`); }
    setTargetAtTime(x, t, tc) { this.check(x, 'setTarget'); this.check(t, 'time'); if (!(tc > 0)) problems.push(`${this.name} time constant ${tc}`); this.events.push(['target', x, t, tc]); this._v = x; return this; }
    setValueAtTime(x, t) { this.check(x, 'setValue'); this.events.push(['set', x, t]); this._v = x; return this; }
    linearRampToValueAtTime(x, t) { this.check(x, 'ramp'); this.events.push(['ramp', x, t]); this._v = x; return this; }
    exponentialRampToValueAtTime(x, t) { this.check(x, 'expRamp'); if (!(x > 0)) problems.push(`${this.name} exp ramp to ${x}`); this.events.push(['exp', x, t]); this._v = x; return this; }
    cancelScheduledValues() { return this; }
  }
  class Node { constructor(ctx) { this.ctx = ctx; this.outs = []; } connect(n) { if (n instanceof Param && this.gain) this.gain.mod = true; this.outs.push(n); return n; } disconnect() { this.outs = []; } }
  class Ctx {
    constructor() { this.sampleRate = 48000; this.destination = new Node(this); this.state = 'suspended'; this.made = { osc: 0 }; this.oscs = []; }
    get currentTime() { return clock.now; }
    resume() { this.state = 'running'; return Promise.resolve(); }
    createGain() { const n = new Node(this); n.gain = new Param('gain', 1); return n; }
    createBiquadFilter() { const n = new Node(this); n.frequency = new Param('filter.freq', 350); n.Q = new Param('Q', 1); n.gain = new Param('filter.gain', 0); n.type = 'lowpass'; return n; }
    createStereoPanner() { const n = new Node(this); n.pan = new Param('pan', 0); return n; }
    createDynamicsCompressor() { const n = new Node(this); for (const k of ['threshold', 'ratio', 'attack', 'release', 'knee']) n[k] = new Param(k, 0); return n; }
    createConvolver() { return new Node(this); }
    createBufferSource() { const n = new Node(this); n.start = () => { n.started = true; }; n.stop = () => {}; this.made.src = (this.made.src || 0) + 1; return n; }
    createBuffer(ch, len) { const d = Array.from({ length: ch }, () => new Float32Array(len)); return { getChannelData: c => d[c] }; }
    createPeriodicWave(re, im) { for (const x of im) if (!Number.isFinite(x)) problems.push('wave NaN'); return { re, im }; }
    createOscillator() { const n = new Node(this); n.frequency = new Param('osc.freq', 440); n.detune = new Param('detune', 0); n.setPeriodicWave = w => { n.wave = w; }; n.start = t => { n.started = true; if (t != null && !Number.isFinite(t)) problems.push('osc start ' + t); }; n.stop = t => { n.stopped = true; if (t != null && !Number.isFinite(t)) problems.push('osc stop ' + t); }; this.made.osc++; this.oscs.push(n); return n; }
  }
  return { Ctx, problems, params };
}
module.exports = { makeMock };
