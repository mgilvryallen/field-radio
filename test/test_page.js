// node test/test_page.js (needs jsdom: npm i jsdom, or NODE_PATH pointing at one)
// Loads index.html in a simulated browser with the services blocked, then with canned answers, and drives the controls.
const assert = require('assert');
const fs = require('fs'), path = require('path');
const { JSDOM } = require('jsdom');
const { makeMock } = require('./mockaudio.js');
let pass = 0; const ok = (c, m) => { assert(c, m); pass++; };
const dir = path.join(__dirname, '..');
const wait = ms => new Promise(r => setTimeout(r, ms));

async function load(fetchImpl, saved) {
  const html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8').replace(/<script src="[^"]+"><\/script>/g, '');
  const dom = new JSDOM(html, { runScripts: 'outside-only', pretendToBeVisual: true, url: 'https://example.org/field-radio/' });
  const w = dom.window;
  const clock = { get now() { return w.performance.now() / 1000; } };
  const mock = makeMock(clock);
  w.AudioContext = mock.Ctx;
  w.fetch = fetchImpl;
  w.matchMedia = () => ({ matches: false, addEventListener() {} });
  // a canvas that draws nothing but accepts every call
  const noop = new Proxy({}, { get: (t, k) => k === 'createLinearGradient' ? () => ({ addColorStop() {} }) : (typeof k === 'string' ? (t[k] !== undefined ? t[k] : () => {}) : undefined), set: (t, k, v) => { t[k] = v; return true; } });
  w.HTMLCanvasElement.prototype.getContext = () => noop;
  if (saved) for (const [k, v] of Object.entries(saved)) w.localStorage.setItem('fieldradio.' + k, JSON.stringify(v));
  const errors = [];
  w.addEventListener('error', e => errors.push(e.message));
  for (const f of ['engine.js', 'nature.js', 'sound.js', 'app.js']) w.eval(fs.readFileSync(path.join(dir, f), 'utf8'));
  return { w, d: w.document, mock, errors };
}

(async () => {
  // 1. services blocked (as inside a claude.ai page): a sample moment, and it plays
  const blocked = async () => { throw new TypeError('blocked by policy'); };
  let { w, d, mock, errors } = await load(blocked);
  await wait(50);
  ok(d.getElementById('place').textContent === 'Talent', 'opens on a sample moment: ' + d.getElementById('place').textContent);
  ok(d.querySelectorAll('#why li').length >= 3, 'why lines shown');
  ok(/sample/i.test(d.getElementById('note').textContent), 'says it is a sample');
  ok(d.querySelectorAll('#tuning option').length === 12, 'Auto plus 11 tunings');
  d.getElementById('play').click();
  await wait(50);
  ok(d.getElementById('play').textContent === 'Stop', 'playing');
  ok(mock.problems.length === 0, 'no bad audio values');
  // pick a tuning: the why line follows
  const t = d.getElementById('tuning'); t.value = 'DDAD'; t.dispatchEvent(new w.Event('change'));
  ok(/DDAD/.test(d.querySelector('#why li').textContent), 'why names the chosen tuning');
  ok(JSON.parse(w.localStorage.getItem('fieldradio.prefs')).tuning === 'DDAD', 'tuning remembered');
  // turn the weather by hand
  const set = (id, v) => { const el = d.getElementById(id); el.value = v; el.dispatchEvent(new w.Event('input')); };
  set('h-wind', 15); set('h-rain', 4); set('h-hour', 2);
  const why = [...d.querySelectorAll('#why li')].map(li => li.textContent).join(' ');
  ok(/Wind 34 mph/.test(why) && /Rain at 4\.0/.test(why) && /sun is down/.test(why), 'hand weather shows: ' + why);
  ok(d.body.classList.contains('night'), 'night colours at 2 AM');
  set('h-hour', 13); set('h-month', 6); set('h-rain', 0); set('h-cloud', 0);
  ok(!d.body.classList.contains('night') && /summer/.test(d.querySelector('#why li').textContent), 'summer afternoon by hand');
  // a sample from the sheet
  d.getElementById('place').click();
  ok(d.getElementById('sheet').classList.contains('open'), 'place sheet opens');
  d.querySelector('#samples button[data-id="abroad"]').click();
  ok(d.getElementById('place').textContent === 'Doolin' && !d.getElementById('sheet').classList.contains('open'), 'sample chosen');
  // search fails politely when blocked
  d.getElementById('place').click();
  d.getElementById('q').value = 'Talent';
  d.getElementById('search').dispatchEvent(new w.Event('submit', { cancelable: true }));
  await wait(20);
  ok(/can\u2019t be reached/.test(d.getElementById('results').textContent), 'blocked search says so');
  d.getElementById('play').click();
  ok(d.getElementById('play').textContent === 'Play', 'stops');
  ok(errors.length === 0, 'no page errors: ' + errors.join('; '));
  w.close();

  // 2. services answering: search, choose a place, live readings
  const live = async url => ({ ok: true, status: 200, json: async () => {
    if (url.includes('geocoding')) return { results: [{ name: 'Talent', admin1: 'Oregon', country_code: 'US', latitude: 42.246, longitude: -122.788 }] };
    if (url.includes('forecast')) return { current: { wind_speed_10m: 3, wind_gusts_10m: 9, rain: 0, showers: 0, cloud_cover: 20, temperature_2m: 8, relative_humidity_2m: 70 } };
    if (url.includes('bbox')) return { features: [{ geometry: { coordinates: [-122.8, 42.25] }, properties: { monitoring_location_id: 'USGS-14353500', time: new Date().toISOString(), value: '88' } }] };
    if (url.includes('monitoring-locations')) return { features: [{ properties: { monitoring_location_name: 'WAGNER CREEK NEAR TALENT, OR' } }] };
    if (url.includes('latest-continuous')) return { features: [{ properties: { time: new Date().toISOString(), value: '88' } }] };
    if (url.includes('/continuous/')) return { features: [{ properties: { value: '40' } }, { properties: { value: '42' } }] };
    if (url.includes('species_counts')) return { results: [{ count: 9, taxon: { rank: 'species', name: 'Sialia mexicana', preferred_common_name: 'Western Bluebird' } }] };
    return {};
  } });
  ({ w, d, mock, errors } = await load(live));
  d.getElementById('q').value = 'Talent';
  d.getElementById('search').dispatchEvent(new w.Event('submit', { cancelable: true }));
  await wait(30);
  d.querySelector('#results button').click();
  await wait(1500);       // iNaturalist requests are spaced a second apart
  const lines = [...d.querySelectorAll('#why li')].map(li => li.textContent).join(' ');
  ok(/Wagner Creek near Talent at 88 cfs, high for the week/.test(lines), 'live river line: ' + lines);
  ok(/Wind 7 mph, gusting 20/.test(lines), 'live wind line');
  ok(JSON.parse(w.localStorage.getItem('fieldradio.place')).name === 'Talent', 'place remembered');
  ok(d.getElementById('note').textContent === '', 'no warning when all came through');
  ok(errors.length === 0, 'no page errors: ' + errors.join('; '));
  w.close();

  // 3. a remembered place opens straight to it
  ({ w, d, errors } = await load(live, { place: { name: 'Ashland', region: 'Oregon', lat: 42.19, lon: -122.71 } }));
  await wait(1500);
  ok(d.getElementById('place').textContent === 'Ashland' && /cfs/.test(d.getElementById('why').textContent), 'remembered place reads live');
  w.close();

  console.log('page tests passed:', pass);
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
