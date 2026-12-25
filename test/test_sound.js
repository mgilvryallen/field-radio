// node test/test_sound.js : the whole sound engine against a stand-in AudioContext, on a virtual clock.
const assert = require('assert');
let pass = 0; const ok = (c, m) => { assert(c, m); pass++; };

// virtual time: setTimeout runs only when the test moves the clock
const clock = { now: 0 };
let timers = [], tid = 0;
global.setTimeout = (fn, ms) => { const id = ++tid; timers.push({ id, at: clock.now + (ms || 0) / 1000, fn }); return id; };
global.clearTimeout = id => { timers = timers.filter(t => t.id !== id); };
function advance(sec) {
  const end = clock.now + sec;
  for (;;) {
    timers.sort((a, b) => a.at - b.at);
    const t = timers[0];
    if (!t || t.at > end) break;
    timers.shift(); clock.now = t.at; t.fn();
  }
  clock.now = end;
}

const { makeMock } = require('./mockaudio.js');
const mock = makeMock(clock);
global.AudioContext = mock.Ctx;
const D = require('../engine.js');
const N = require('../nature.js');
const S = require('../sound.js');

(async () => {
  // drone settings from a score stay valid for the drone engine
  for (const smp of N.SAMPLES) {
    const s = N.score(N.sampleNature(smp.id));
    const st = S.droneState(s, 0.7);
    const norm = D.normalizeState(JSON.parse(JSON.stringify(st)));
    ok(st.voices.length === s.tuning.strings.length, 'a voice per string ' + smp.id);
    ok(st.voices.every((v, i) => D.PARAM_KEYS.every(k => JSON.stringify(norm.voices[i][k]) === JSON.stringify(v[k]))), 'drone ranges already inside bounds ' + smp.id);
    ok(st.globals.key === s.key && st.globals.motion === s.motion, 'globals follow the score ' + smp.id);
  }

  const events = [];
  let seed = 11; const rng = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const radio = new S.FieldRadio({ onEvent: e => events.push(e), rng });
  radio.setScore(N.score(N.sampleNature('spring'), { intensity: 0.8 }));
  await radio.start();
  ok(radio.running && radio.ctx.state === 'running', 'started');
  ok(radio.drone.live.size === 4, 'four drone voices for ADAE');
  ok(radio.ctx.made.src === 3, 'wind, water and rain beds running');

  advance(600);   // ten minutes of a spring morning
  const kinds = t => events.filter(e => e.type === t).length;
  ok(kinds('note') > 20, 'the tune played: ' + kinds('note') + ' notes');
  ok(kinds('bird') > 10, 'birds sang: ' + kinds('bird'));
  const sung = new Set(events.filter(e => e.type === 'bird').map(e => e.name));
  ok([...sung].every(n => N.SAMPLES.find(x => x.id === 'spring').birds.some(b => b[0] === n)), 'only birds seen there sing');
  ok(kinds('drop') === 0, 'no raindrops on a dry morning');

  // the weather turns: storm with rain
  events.length = 0;
  radio.setScore(N.score(N.sampleNature('storm'), { intensity: 0.8 }));
  advance(300);
  ok(kinds('drop') > 50, 'rain falls: ' + kinds('drop'));
  ok(kinds('gust') > 5, 'gusts come: ' + kinds('gust'));
  ok(radio.drone.live.size === 4, 'drone now on GDGD, still four voices');
  const noteFreqs = radio.ctx.oscs.filter(o => o !== radio.babLfo).flatMap(o => o.frequency.events.map(e => e[1]));
  ok(radio.babLfo.frequency.events.every(e => e[1] > 1 && e[1] < 12), 'water babble wobble rate sane');
  ok(noteFreqs.every(f => f > 20 && f < 12000), 'every pitch audible and sane: ' + noteFreqs.filter(f => !(f > 20 && f < 12000)).slice(0, 8).join(', '));

  // night: few birds
  events.length = 0;
  radio.setScore(N.score(N.sampleNature('night'), { intensity: 0.5 }));
  advance(600);
  ok(kinds('bird') < 8, 'night is quiet: ' + kinds('bird') + ' calls in ten minutes');
  ok(kinds('note') > 0, 'the tune still wanders at night');

  // nothing out of range anywhere
  ok(mock.problems.length === 0, 'no bad values: ' + mock.problems.slice(0, 5).join('; '));
  const gains = mock.params.filter(p => p.name === 'gain' && !p.mod).flatMap(p => p.events.map(e => e[1]));
  ok(gains.every(g => g >= 0 && g <= 1.0001), 'gains between 0 and 1, max ' + Math.max(...gains));

  // volume, stop, restart, sleep fade
  radio.setVolume(0.3);
  ok(radio.state.globals.volume === 0.3, 'volume');
  radio.stop(0.5);
  advance(5);
  ok(!radio.running && radio.drone.live.size === 0, 'stopped');
  const n0 = events.length; advance(120);
  ok(events.length === n0, 'nothing plays after stop');
  await radio.start();
  advance(30);
  ok(radio.running && radio.drone.live.size === 4, 'starts again');
  let slept = false;
  radio.fadeOut(60, () => { slept = true; });
  advance(61);
  ok(slept && !radio.running, 'sleep timer fade ends the sound');
  const n1 = events.length; advance(300);
  ok(events.length === n1, 'silence after sleep');
  ok(mock.problems.length === 0, 'still no bad values: ' + mock.problems.slice(0, 5).join('; '));

  console.log('sound tests passed:', pass);
})().catch(e => { console.error(e); process.exit(1); });
