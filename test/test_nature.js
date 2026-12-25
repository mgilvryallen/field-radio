// node test/test_nature.js : the sun, the data layer against canned answers, the score, phrases and bird calls
const assert = require('assert');
const N = require('../nature.js');
const D = require('../engine.js');
let pass = 0; const ok = (c, m) => { assert(c, m); pass++; };

(async () => {
  // sun: Talent, Oregon. Winter solstice local noon (20:00 UTC) ~24.3 degrees; midnight well below
  const lat = 42.25, lon = -122.79;
  const noon = Date.UTC(2026, 11, 21, 20, 11), midnight = Date.UTC(2026, 11, 22, 8, 11);
  ok(Math.abs(N.sunAltitude(noon, lat, lon) - 24.3) < 1, 'winter noon sun ' + N.sunAltitude(noon, lat, lon));
  ok(N.sunAltitude(midnight, lat, lon) < -60, 'midnight sun down');
  const june = Date.UTC(2026, 5, 21, 20, 11);
  ok(Math.abs(N.sunAltitude(june, lat, lon) - 71.2) < 1, 'summer noon sun ' + N.sunAltitude(june, lat, lon));
  ok(N.sunRising(Date.UTC(2026, 11, 21, 17, 0), lat, lon) && !N.sunRising(Date.UTC(2026, 11, 21, 23, 0), lat, lon), 'rising in the morning, sinking in the evening');
  ok(N.phaseOf(-20, true) === 'night' && N.phaseOf(2, true) === 'dawn' && N.phaseOf(2, false) === 'dusk' && N.phaseOf(30, false) === 'day', 'phases');
  ok(N.seasonName(N.seasonOf(noon, lat)) === 'winter' && N.seasonName(N.seasonOf(june, lat)) === 'summer', 'seasons north');
  ok(N.seasonName(N.seasonOf(noon, -33)) === 'summer', 'southern hemisphere December is summer');
  ok(N.inUS({ lat, lon }) && !N.inUS({ lat: 53, lon: -9.4 }) && N.inUS({ lat: 61.2, lon: -149.9 }), 'US box');
  ok(N.prettyGauge('BEAR C AT MEDFORD, OR') === 'Bear Creek at Medford' && N.prettyGauge('ROGUE R NR AGNESS, OREG.') === 'Rogue River near Agness', 'gauge names');

  // data layer with canned answers
  let calls = [], clock = Date.UTC(2026, 11, 24, 18, 0);
  const answers = url => {
    if (url.includes('open-meteo.com/v1/forecast')) return { timezone: 'America/Los_Angeles', utc_offset_seconds: -28800, current: { wind_speed_10m: 5.5, wind_gusts_10m: 11, wind_direction_10m: 200, rain: 1.2, showers: 0, precipitation: 1.2, snowfall: 0, cloud_cover: 90, temperature_2m: 6, relative_humidity_2m: 91 } };
    if (url.includes('latest-continuous') && url.includes('bbox')) return { features: [
      { geometry: { coordinates: [-122.9, 42.4] }, properties: { monitoring_location_id: 'USGS-14357500', time: new Date(clock - 900e3).toISOString(), value: '1800' } },
      { geometry: { coordinates: [-122.80, 42.26] }, properties: { monitoring_location_id: 'USGS-14357000', time: new Date(clock - 900e3).toISOString(), value: '210' } },
      { geometry: { coordinates: [-122.81, 42.25] }, properties: { monitoring_location_id: 'USGS-1430000', time: new Date(clock - 10 * 86400e3).toISOString(), value: '50' } }] };
    if (url.includes('monitoring-locations')) return { features: [{ properties: { monitoring_location_name: 'BEAR CREEK AT MEDFORD, OR' } }] };
    if (url.includes('latest-continuous')) return { features: [{ properties: { time: new Date(clock - 600e3).toISOString(), value: '230' } }] };
    if (url.includes('/continuous/')) return { features: [100, 120, 110, 115, 130].map(v => ({ properties: { value: String(v) } })) };
    if (url.includes('species_counts')) return { results: [{ count: 30, taxon: { rank: 'species', name: 'Cyanocitta stelleri', preferred_common_name: 'Steller\u2019s Jay' } }, { count: 5, taxon: { rank: 'genus', name: 'Junco' } }, { count: 12, taxon: { rank: 'species', name: 'Sitta carolinensis', preferred_common_name: 'White-breasted Nuthatch' } }] };
    if (url.includes('geocoding')) return { results: [{ name: 'Talent', admin1: 'Oregon', country_code: 'US', country: 'United States', latitude: 42.24, longitude: -122.78 }] };
    throw new Error('unexpected ' + url);
  };
  const fakeFetch = async url => { calls.push(url); return { ok: true, status: 200, json: async () => answers(url) }; };
  const store = N.memoryStore();
  const data = N.makeData({ fetch: fakeFetch, store, now: () => clock });
  const p = { name: 'Talent', lat, lon };
  const r = await data.read(p);
  ok(r.failed === 0, 'all three read');
  ok(r.weather.wind === 5.5 && r.weather.gust === 11 && r.weather.rain === 1.2, 'weather parsed');
  ok(r.water.id === '14357000' && r.water.name === 'Bear Creek at Medford' && r.water.flow === 230 && r.water.median === 115, 'nearest live gauge, its flow and week median');
  ok(r.birds.length === 2 && r.birds[0].name === 'Steller\u2019s Jay', 'species only');
  const n1 = calls.length;
  await data.read(p);
  ok(calls.length === n1, 'second read comes from the cache: ' + (calls.length - n1));
  clock += 25 * 60e3;
  await data.read(p);
  ok(calls.filter(u => u.includes('forecast')).length === 2, 'weather fetched again after 20 minutes');
  ok(calls.filter(u => u.includes('species_counts')).length === 1, 'birds stay cached for hours');
  ok(calls.filter(u => u.includes('bbox')).length === 1, 'the gauge choice stays cached');
  // services down: stale copies
  clock += 3600e3;
  const down = N.makeData({ fetch: async () => { throw new Error('offline'); }, store, now: () => clock });
  const r2 = await down.read(p);
  ok(r2.weather && r2.weather.stale && r2.birds.length === 2, 'falls back to the last readings when offline');
  // nothing cached, nothing reachable
  const none = await N.makeData({ fetch: async () => { throw new Error('blocked'); } }).read(p);
  ok(none.failed === 3 && !none.weather, 'blocked services report three failures');
  // outside the US: no gauge search at all
  calls = [];
  const ie = await data.read({ name: 'Doolin', lat: 53.016, lon: -9.377 });
  ok(ie.water === null && !calls.some(u => u.includes('usgs')), 'no USGS call outside the US');
  ok((await data.places('Talent'))[0].region === 'Oregon', 'place search');

  // score
  for (const smp of N.SAMPLES) {
    const s = N.score(N.sampleNature(smp.id), { intensity: 0.6 });
    ok(D.TUNINGS.some(t => t.id === s.tuningId), 'tuning ' + smp.id);
    for (const k of ['bright', 'windAmt', 'gustAmt', 'rainAmt', 'waterAmt', 'birdRate', 'motion', 'room']) ok(s[k] >= 0 && s[k] <= 1 && isFinite(s[k]), `${k} in 0..1 for ${smp.id}: ${s[k]}`);
    ok(s.motifEvery > 5 && s.motifEvery < 60, 'motif spacing ' + smp.id);
    ok(s.why.length >= 2 && s.why.every(l => typeof l === 'string' && l.length > 10 && !/NaN|undefined/.test(l)), 'why lines ' + smp.id + ': ' + s.why.join(' | '));
  }
  const storm = N.score(N.sampleNature('storm')), calm = N.score(N.sampleNature('frost'));
  ok(storm.windAmt > calm.windAmt && storm.motion > calm.motion && storm.rainAmt > 0.3, 'storm moves more than a still dawn');
  ok(N.score(N.sampleNature('night')).birdRate < N.score(N.sampleNature('spring')).birdRate, 'birds quieter at night than a spring morning');
  ok(N.score(N.sampleNature('summer')).mode === 'ionian' && N.score(N.sampleNature('night')).mode === 'aeolian', 'bright day major, night minor');
  ok(N.score(N.sampleNature('storm')).waterWord === 'high for the week', 'river high for the week');
  ok(N.score(N.sampleNature('abroad')).why.some(l => /No river gauge/.test(l)) === false, 'abroad with rain says nothing false about water');
  ok(N.score(N.sampleNature('storm'), { tuning: 'DDAD' }).tuningId === 'DDAD', 'chosen tuning wins over auto');
  ok(N.score(N.sampleNature('storm'), { tuning: 'junk' }).tuningId === N.score(N.sampleNature('storm')).tuningId, 'unknown tuning falls back to auto');
  const hi = N.score(N.sampleNature('spring'), { intensity: 1 }), lo = N.score(N.sampleNature('spring'), { intensity: 0 });
  ok(hi.motifEvery < lo.motifEvery && hi.birdEvery < lo.birdEvery, 'intensity makes it busier');
  ok(N.score({ place: p, time: noon }).why.length >= 1, 'score with only a place and time');

  // phrases: notes in the mode, inside a 2-octave window, ending on home (key or fifth)
  let seed = 3; const rng = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (const smp of N.SAMPLES) {
    const s = N.score(N.sampleNature(smp.id));
    const k = D.pc(s.key);
    for (let i = 0; i < 200; i++) {
      const ph = N.phrase(s, rng);
      ok(ph.length >= 4 && ph.length <= 20, 'phrase length');
      const mids = ph.map(n => n.midi);
      ok(Math.max(...mids) - Math.min(...mids) <= 24, 'range within two octaves');
      ok(ph.every(n => s.scale.includes((((n.midi - k) % 12) + 12) % 12)), 'every note in the mode');
      ok(ph.filter(n => !n.cut).every(n => s.penta.includes((((n.midi - k) % 12) + 12) % 12)), 'main notes in the five-note set');
      const end = (((mids[mids.length - 1] - k) % 12) + 12) % 12;
      ok(end === 0 || end === 7, 'ends home');
      ok(ph.every(n => n.beats > 0 && n.vel > 0 && n.vel <= 1), 'durations and loudness');
    }
  }

  // bird calls: same species same shape, different species differ, pitches sensible
  const a = N.birdCall('Steller\u2019s Jay'), b = N.birdCall('Steller\u2019s Jay'), c = N.birdCall('Lesser Goldfinch');
  ok(JSON.stringify(a) === JSON.stringify(b) && JSON.stringify(a) !== JSON.stringify(c), 'calls stable per species');
  ok(a[0].rough && !c[0].rough, 'jays are rough, finches not');
  ok(N.birdCall('Great Horned Owl').every(x => x.f0 < 700), 'owls are low');
  for (const name of ['Bushtit', 'American Robin', 'Common Raven', 'Western Screech-Owl', 'Tree Swallow']) {
    const call = N.birdCall(name, rng);
    ok(call.length >= 1 && call.every(x => x.f0 > 200 && x.f0 < 9000 && x.f1 > 150 && x.f1 < 9500 && x.dur > 0 && x.gap >= 0), 'call ' + name);
  }
  const list = [{ name: 'A', count: 100 }, { name: 'B', count: 1 }];
  const tally = { A: 0, B: 0 }; for (let i = 0; i < 2000; i++) tally[N.pickBird(list, rng).name]++;
  ok(tally.A > tally.B * 4 && tally.B > 0, 'common birds sing more, rare ones still do');
  ok(N.pickBird([], rng) === null, 'no birds, no pick');

  console.log('nature tests passed:', pass);
})().catch(e => { console.error(e); process.exit(1); });
