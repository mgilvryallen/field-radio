/* Field Radio: reading the outdoors and turning it into a score.
   Everything here is plain logic (runs in Node for tests): the sun, the data services with caching,
   the mapping from weather, water, birds and time into musical choices, phrases and bird calls. */
(function (root) {
  'use strict';
  const D = root.Drone || (typeof require === 'function' ? require('./engine.js') : null);

  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const lerp = (a, b, t) => a + (b - a) * t;
  const fin = v => typeof v === 'number' && isFinite(v);

  /* ---------------- sun and season ---------------- */

  // Sun altitude in degrees (NOAA's short form; good to well under a degree)
  function sunAltitude(ms, lat, lon) {
    const rad = Math.PI / 180;
    const d = ms / 86400000 + 2440587.5 - 2451545.0;
    const g = (357.529 + 0.98560028 * d) * rad;
    const q = 280.459 + 0.98564736 * d;
    const L = (q + 1.915 * Math.sin(g) + 0.020 * Math.sin(2 * g)) * rad;
    const e = (23.439 - 0.00000036 * d) * rad;
    const dec = Math.asin(Math.sin(e) * Math.sin(L));
    const ra = Math.atan2(Math.cos(e) * Math.sin(L), Math.cos(L));
    const gmst = (18.697374558 + 24.06570982441908 * d) % 24;
    const ha = ((gmst * 15 + lon) * rad - ra);
    const alt = Math.asin(Math.sin(lat * rad) * Math.sin(dec) + Math.cos(lat * rad) * Math.cos(dec) * Math.cos(ha));
    return alt / rad;
  }
  // Is the sun climbing (morning) or sinking (evening)?
  function sunRising(ms, lat, lon) { return sunAltitude(ms + 600000, lat, lon) > sunAltitude(ms, lat, lon); }

  function phaseOf(alt, rising) {
    if (alt < -10) return 'night';
    if (alt < 6) return rising ? 'dawn' : 'dusk';
    return 'day';
  }
  // 0 = midwinter, 0.5 = midsummer, for whichever hemisphere
  function seasonOf(ms, lat) {
    const d = new Date(ms);
    const start = Date.UTC(d.getUTCFullYear(), 0, 1);
    const doy = (ms - start) / 86400000;
    let s = ((doy + 10) / 365.25) % 1;          // Dec 21 -> 0
    if (lat < 0) s = (s + 0.5) % 1;
    return s;
  }
  const SEASON_NAMES = ['winter', 'spring', 'summer', 'fall'];
  function seasonName(s) { return SEASON_NAMES[Math.floor(((s + 0.125) % 1) * 4)]; }
  // 0 in deep winter, 1 in high summer
  const warmth = s => (1 - Math.cos(s * 2 * Math.PI)) / 2;

  /* ---------------- data services, cached ---------------- */

  const METEO = 'https://api.open-meteo.com/v1/forecast';
  const PLACES = 'https://geocoding-api.open-meteo.com/v1/search';
  const USGS = 'https://api.waterdata.usgs.gov/ogcapi/v1';
  const INAT = 'https://api.inaturalist.org/v1';
  const TTL = { weather: 20 * 60e3, water: 15 * 60e3, gauge: 7 * 86400e3, week: 6 * 3600e3, birds: 6 * 3600e3, place: 30 * 86400e3 };

  function memoryStore() {
    const m = new Map();
    return { get: k => m.has(k) ? JSON.parse(m.get(k)) : null, set: (k, v) => m.set(k, JSON.stringify(v)) };
  }
  function browserStore(prefix) {
    return {
      get(k) { try { const s = root.localStorage.getItem(prefix + k); return s ? JSON.parse(s) : null; } catch (e) { return null; } },
      set(k, v) { try { root.localStorage.setItem(prefix + k, JSON.stringify(v)); } catch (e) { /* full or blocked */ } }
    };
  }
  const placeKey = p => p.lat.toFixed(2) + ',' + p.lon.toFixed(2);
  const ymd = ms => new Date(ms).toISOString().slice(0, 10);
  function km(a, b) {
    const r = Math.PI / 180, dLat = (b.lat - a.lat) * r, dLon = (b.lon - a.lon) * r;
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLon / 2) ** 2;
    return 12742 * Math.asin(Math.sqrt(h));
  }
  // Rough box around the lower 48, Alaska, Hawaii and Puerto Rico: places outside it get no gauge search
  function inUS(p) {
    const box = (a, b, c, d) => p.lat >= a && p.lat <= b && p.lon >= c && p.lon <= d;
    return box(24, 50, -125, -66) || box(51, 72, -170, -129) || box(18.5, 22.5, -161, -154) || box(17.8, 18.6, -67.5, -65.2);
  }

  function makeData(opts) {
    opts = opts || {};
    const fetchFn = opts.fetch || (root.fetch && root.fetch.bind(root));
    const store = opts.store || memoryStore();
    const now = opts.now || Date.now;
    let lastInat = 0;

    async function getJSON(url, ms) {
      const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timer = ctrl ? setTimeout(() => ctrl.abort(), ms || 20000) : null;
      try {
        const res = await fetchFn(url, ctrl ? { signal: ctrl.signal } : undefined);
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return await res.json();
      } finally { if (timer) clearTimeout(timer); }
    }
    // Fresh copy if young enough; otherwise fetch, and fall back to the stale copy if the fetch fails
    async function cached(key, ttl, load) {
      const c = store.get(key);
      if (c && now() - c.at < ttl) return c.v;
      try {
        const v = await load();
        store.set(key, { at: now(), v });
        return v;
      } catch (err) {
        if (c) return Object.assign({}, c.v, { stale: true });
        throw err;
      }
    }

    async function places(text) {
      const q = String(text || '').trim();
      if (!q) return [];
      const j = await getJSON(`${PLACES}?name=${encodeURIComponent(q)}&count=8&language=en&format=json`);
      return (j.results || []).map(r => ({
        name: r.name, region: [r.admin1, r.country_code === 'US' ? '' : r.country].filter(Boolean).join(', '),
        lat: r.latitude, lon: r.longitude
      }));
    }

    function weather(p) {
      return cached('weather.' + placeKey(p), TTL.weather, async () => {
        const j = await getJSON(`${METEO}?latitude=${p.lat.toFixed(3)}&longitude=${p.lon.toFixed(3)}` +
          '&current=temperature_2m,relative_humidity_2m,wind_speed_10m,wind_direction_10m,wind_gusts_10m,precipitation,rain,showers,snowfall,cloud_cover,is_day' +
          '&wind_speed_unit=ms&timezone=auto');
        const c = j.current || {};
        return {
          wind: num(c.wind_speed_10m), gust: num(c.wind_gusts_10m), dir: num(c.wind_direction_10m),
          rain: (num(c.rain) || 0) + (num(c.showers) || 0), precip: num(c.precipitation), snow: num(c.snowfall),
          cloud: num(c.cloud_cover), temp: num(c.temperature_2m), humidity: num(c.relative_humidity_2m),
          tz: j.timezone || null, offset: num(j.utc_offset_seconds)
        };
      });
    }

    // The nearest gauge that reports flow, within about 40 km; null outside the US or when none is near
    async function water(p) {
      if (!inUS(p)) return null;
      const g = await cached('gauge.' + placeKey(p), TTL.gauge, async () => {
        for (const span of [0.12, 0.3]) {
          const bbox = [p.lon - span * 1.3, p.lat - span, p.lon + span * 1.3, p.lat + span].map(x => x.toFixed(3)).join(',');
          const j = await getJSON(`${USGS}/collections/latest-continuous/items?f=json&bbox=${bbox}&parameter_code=00060` +
            '&properties=monitoring_location_id,time,value&limit=200');
          const sites = (j.features || []).filter(f => f.geometry && f.geometry.coordinates && fin(num(f.properties.value)) &&
            now() - Date.parse(f.properties.time) < 2 * 86400e3)
            .map(f => ({ id: String(f.properties.monitoring_location_id).replace(/^USGS-/, ''), lat: f.geometry.coordinates[1], lon: f.geometry.coordinates[0] }));
          if (sites.length) {
            sites.forEach(s => { s.km = km(p, s); });
            sites.sort((a, b) => a.km - b.km);
            const s = sites[0];
            try {
              const n = await getJSON(`${USGS}/collections/monitoring-locations/items?f=json&id=USGS-${s.id}&properties=monitoring_location_name&skipGeometry=true&limit=2`);
              const f = (n.features || [])[0];
              s.name = f ? prettyGauge(f.properties.monitoring_location_name) : 'the nearest stream';
            } catch (e) { s.name = 'the nearest stream'; }
            return s;
          }
        }
        return { none: true };
      });
      if (!g || g.none) return null;
      const latest = await cached('flow.' + g.id, TTL.water, async () => {
        const j = await getJSON(`${USGS}/collections/latest-continuous/items?f=json&monitoring_location_id=USGS-${g.id}&parameter_code=00060` +
          '&properties=time,value&skipGeometry=true&limit=5');
        const f = (j.features || []).sort((a, b) => Date.parse(b.properties.time) - Date.parse(a.properties.time))[0];
        if (!f) throw new Error('no reading');
        return { flow: num(f.properties.value), t: Date.parse(f.properties.time) };
      });
      let median = null;
      try {
        const wk = await cached('week.' + g.id, TTL.week, async () => {
          const j = await getJSON(`${USGS}/collections/continuous/items?f=json&monitoring_location_id=USGS-${g.id}&parameter_code=00060&time=P7D` +
            '&properties=value&skipGeometry=true&limit=1000');
          const vals = (j.features || []).map(f => num(f.properties.value)).filter(fin).sort((a, b) => a - b);
          return { median: vals.length ? vals[Math.floor(vals.length / 2)] : null };
        });
        median = wk.median;
      } catch (e) { /* week is a nicety */ }
      return { id: g.id, name: g.name, km: g.km, flow: latest.flow, median };
    }

    async function birds(p) {
      return cached('birds.' + placeKey(p), TTL.birds, async () => {
        const wait = lastInat + 1100 - now();
        if (wait > 0) await new Promise(r => setTimeout(r, wait));
        lastInat = now();
        const d2 = now(), d1 = d2 - 14 * 86400e3;
        const j = await getJSON(`${INAT}/observations/species_counts?lat=${p.lat.toFixed(3)}&lng=${p.lon.toFixed(3)}&radius=40` +
          `&iconic_taxa=Aves&quality_grade=research&captive=false&locale=en&per_page=40&d1=${ymd(d1)}&d2=${ymd(d2)}`);
        return {
          list: (j.results || []).filter(r => r.taxon && r.taxon.rank === 'species')
            .map(r => ({ name: r.taxon.preferred_common_name || r.taxon.name, sci: r.taxon.name, count: r.count }))
        };
      });
    }

    // Everything at once; each part may fail on its own
    async function read(p) {
      const [w, wa, b] = await Promise.allSettled([weather(p), water(p), birds(p)]);
      return {
        place: p,
        weather: w.status === 'fulfilled' ? w.value : null,
        water: wa.status === 'fulfilled' ? wa.value : null,
        birds: b.status === 'fulfilled' ? b.value.list : null,
        failed: [w, wa, b].filter(x => x.status === 'rejected').length,
        at: now()
      };
    }
    return { places, weather, water, birds, read, getJSON };
  }
  const num = v => (v === null || v === undefined || v === '') ? NaN : Number(v);
  // "BEAR C AT MEDFORD, OR" -> "Bear Creek at Medford"
  function prettyGauge(s) {
    const words = { C: 'Creek', CK: 'Creek', CR: 'Creek', R: 'River', RV: 'River', NR: 'near', AB: 'above', BL: 'below', BLW: 'below',
      ABV: 'above', AT: 'at', NEAR: 'near', ABOVE: 'above', BELOW: 'below', OF: 'of', AND: 'and', THE: 'the', NF: 'North Fork', SF: 'South Fork', MF: 'Middle Fork', EF: 'East Fork', WF: 'West Fork', TRIB: 'tributary', L: 'Lake', SL: 'Slough', BR: 'Branch' };
    const base = String(s || '').split(',')[0].trim();
    return base.split(/\s+/).map((w, i) => {
      const u = w.toUpperCase().replace(/\./g, '');
      if (words[u]) return words[u];
      return w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();
    }).join(' ') || 'the nearest stream';
  }

  /* ---------------- from nature to a score ---------------- */

  // Modes as semitones above the key note
  const MODES = {
    ionian: [0, 2, 4, 5, 7, 9, 11], mixolydian: [0, 2, 4, 5, 7, 9, 10], dorian: [0, 2, 3, 5, 7, 9, 10], aeolian: [0, 2, 3, 5, 7, 8, 10]
  };
  // Five-note sets inside each mode, for the wandering tune
  const PENTA = { ionian: [0, 2, 4, 7, 9], mixolydian: [0, 2, 4, 7, 9], dorian: [0, 2, 3, 7, 9], aeolian: [0, 3, 5, 7, 10] };
  const MODE_WORD = { ionian: 'major', mixolydian: 'mixolydian', dorian: 'dorian', aeolian: 'minor' };
  // Ladder from darkest to brightest
  const LADDER = ['aeolian', 'dorian', 'mixolydian', 'ionian'];

  // When the tuning is Auto: one that suits the season and hour
  function autoTuning(season, phase) {
    const sn = seasonName(season);
    if (phase === 'night') return sn === 'summer' ? 'AEAE' : 'DDAD';
    if (sn === 'winter') return phase === 'day' ? 'GDGD' : 'DADAE';
    if (sn === 'spring') return phase === 'dawn' ? 'AEAC#' : 'ADAE';
    if (sn === 'summer') return phase === 'day' ? 'AEAE' : 'AEAC#';
    return phase === 'day' ? 'GDAE' : 'EBEB';
  }

  /* nature: { place, time, weather, water, birds } (any part may be missing)
     prefs: { tuning: 'auto' or an id, intensity: 0..1 } */
  function score(nature, prefs) {
    prefs = prefs || {};
    const p = nature.place || { lat: 42.2, lon: -122.7, name: 'here' };
    const t = nature.time || Date.now();
    const alt = fin(nature.sunAlt) ? nature.sunAlt : sunAltitude(t, p.lat, p.lon);
    const rising = nature.rising != null ? nature.rising : sunRising(t, p.lat, p.lon);
    const phase = phaseOf(alt, rising);
    const season = fin(nature.season) ? nature.season : seasonOf(t, p.lat);
    const sn = seasonName(season);
    const warm = warmth(season);
    const w = nature.weather || {};
    const intensity = clamp(fin(prefs.intensity) ? prefs.intensity : 0.6, 0, 1);

    const tuningId = prefs.tuning && prefs.tuning !== 'auto' && D.TUNINGS.some(x => x.id === prefs.tuning) ? prefs.tuning : autoTuning(season, phase);
    const tuning = D.TUNINGS.find(x => x.id === tuningId);
    // C# calico and the 5-string tunings carry their own colours; the key is the tuning's own
    const key = tuning.key;

    // Brightness: sun height, less under cloud, a little more in summer
    const cloud = fin(w.cloud) ? w.cloud / 100 : 0.3;
    let bright = clamp((alt + 12) / 60, 0, 1) * (1 - cloud * 0.45) + warm * 0.12;
    if (fin(w.rain) && w.rain > 0.2) bright -= 0.12;
    bright = clamp(bright, 0, 1);
    // Mode: brightness picks a rung on the ladder; calico's major third and night's dark pull it
    let rung = Math.round(bright * 3);
    if (tuningId === 'AEAC#' || tuningId === 'DADF#' || tuningId === 'GDGB') rung = Math.max(rung, 2);
    const mode = LADDER[clamp(rung, 0, 3)];

    const wind = fin(w.wind) ? w.wind : 0;
    const gust = fin(w.gust) ? Math.max(w.gust, wind) : wind;
    const windAmt = clamp(wind / 13, 0, 1);
    const gustAmt = clamp((gust - wind) / 9, 0, 1);
    const rain = fin(w.rain) ? w.rain : 0;
    const snow = fin(w.snow) ? w.snow : 0;
    const rainAmt = clamp(Math.log10(1 + rain * 4) / 1.3, 0, 1);

    // Water: a nearby gauge's flow against its week, or else just the rain
    const wa = nature.water;
    let waterAmt = 0, waterWord = '';
    if (wa && fin(wa.flow)) {
      const size = clamp(Math.log10(Math.max(1, wa.flow)) / 4.5, 0.15, 1);        // 30 cfs creek ~0.33, 30000 cfs river ~1
      const vsWeek = wa.median > 0 ? clamp(Math.log2(wa.flow / wa.median), -2, 2) : 0;
      waterAmt = clamp(size * (1 + vsWeek * 0.22), 0.1, 1) * (wa.km > 25 ? 0.8 : 1);
      waterWord = vsWeek > 0.5 ? 'high for the week' : vsWeek < -0.5 ? 'low for the week' : 'about usual for the week';
    }

    const birds = (nature.birds || []).slice(0, 30);
    const kinds = birds.length;
    // Dawn chorus: birds sing most in the first hours of light, least at night and in winter
    const chorus = phase === 'dawn' ? 1 : phase === 'day' ? (rising ? 0.85 : 0.5) : phase === 'dusk' ? 0.5 : 0.05;
    const birdRate = kinds ? clamp(chorus * (0.35 + warm * 0.65) * clamp(kinds / 10, 0.3, 1) * (1 - windAmt * 0.5) * (1 - rainAmt * 0.6), 0, 1) : 0;

    // How much the tune and the drone move
    const density = clamp(0.25 + warm * 0.3 + bright * 0.2 + windAmt * 0.15 - rainAmt * 0.1, 0.1, 1) * (0.4 + intensity * 0.9);
    const motion = clamp(0.25 + windAmt * 0.6 + gustAmt * 0.3, 0.15, 1) * (0.5 + intensity * 0.6);
    const pace = clamp(2.2 - windAmt * 1.4 - intensity * 0.4 + (phase === 'night' ? 0.6 : 0), 0.5, 3);
    const room = clamp(0.25 + (fin(w.humidity) ? w.humidity / 100 : 0.5) * 0.25 + (phase === 'night' ? 0.15 : 0) + snow * 0.2, 0.15, 0.85);

    const s = {
      place: p, time: t, sunAlt: alt, phase, season, seasonName: sn, tuningId, tuning, key, mode,
      scale: MODES[mode], penta: PENTA[mode], bright, windAmt, gustAmt, rainAmt, snow, waterAmt, waterWord,
      wind, gust, rain, cloud, birdRate, birds, density, motion, pace, room, intensity,
      motifEvery: lerp(46, 9, clamp(density, 0, 1)),            // seconds between phrases, on average
      birdEvery: birdRate > 0 ? 3.5 * Math.pow(60, 1 - birdRate) / (0.5 + intensity) : Infinity     // about 3 minutes apart when barely singing, seconds apart in a dawn chorus
    };
    s.why = whyLines(s, nature);
    return s;
  }

  const kindsWord = n => n === 1 ? 'One kind of bird' : n + ' kinds of birds';
  const NOTE_LETTER = k => k.replace('#', '\u266f');
  function whyLines(s, nature) {
    const lines = [];
    const sunWord = s.phase === 'night' ? 'the sun is down' : s.phase === 'dawn' ? 'first light' : s.phase === 'dusk' ? 'last light' :
      `the sun ${Math.round(s.sunAlt)}\u00b0 up`;
    const bright = s.bright > 0.66 ? 'Bright' : s.bright > 0.33 ? 'Soft' : 'Dark';
    lines.push(`${bright} ${NOTE_LETTER(s.key)} ${MODE_WORD[s.mode]} over ${s.tuning.strings.map(x => x.replace(/\d/, '')).join('')}: ${sunWord} on a ${s.seasonName} ${s.phase === 'night' ? 'night' : s.phase === 'day' ? 'day' : 'sky'}${s.cloud > 0.75 ? ' under cloud' : ''}.`);
    if (s.wind >= 0.5) lines.push(`Wind ${Math.round(s.wind * 2.237)} mph${s.gust - s.wind > 2 ? ', gusting ' + Math.round(s.gust * 2.237) : ''}, so the drone moves${s.windAmt > 0.4 ? ' a lot' : ''} and the air hisses.`);
    else if (nature.weather) lines.push('No wind, so the drone holds still.');
    if (s.rain > 0.05) lines.push(`Rain at ${s.rain.toFixed(1)} mm an hour on the roof.`);
    if (s.snow > 0) lines.push('Snow falling, so the room grows larger and quieter.');
    if (nature.water && fin(nature.water.flow)) lines.push(`${nature.water.name} at ${Math.round(nature.water.flow).toLocaleString('en-US')} cfs, ${s.waterWord}, runs underneath.`);
    else if (nature.water === null && nature.weather && s.rain <= 0.05) lines.push('No river gauge near here, so the only water is rain, when it comes.');
    if (s.birds.length && s.birdRate > 0.02) {
      const names = s.birds.slice(0, 2).map(b => b.name);
      lines.push(`${kindsWord(s.birds.length)} seen nearby these two weeks; ${names.join(' and ')} ${names.length === 1 ? 'calls' : 'call'} ${s.birdRate > 0.5 ? 'often' : 'now and then'}.`);
    } else if (s.birds.length) lines.push(`${kindsWord(s.birds.length)} seen nearby, mostly quiet ${s.phase === 'night' ? 'at night' : 'right now'}.`);
    return lines;
  }

  /* ---------------- the wandering tune ---------------- */

  // Scale notes (midi) between lo and hi, from a set of semitones above the key
  function scaleNotes(key, set, lo, hi) {
    const k = D.pc(key), out = [];
    for (let m = lo; m <= hi; m++) if (set.includes((((m - k) % 12) + 12) % 12)) out.push(m);
    return out;
  }

  // A short fiddle-ish phrase: mostly steps in the five-note set, a leap now and then, a cut (grace note) on some
  // long notes, ending on the key note or its fifth. Durations in beats.
  function phrase(s, rng) {
    rng = rng || Math.random;
    const k = D.pc(s.key);
    const lo = 60 + ((k - 60 % 12 + 12) % 12) - (s.bright < 0.3 ? 12 : 0);      // key note in octave 4 (3 when dark)
    const hi = lo + 19;
    const pool = scaleNotes(s.key, s.penta, lo, hi);
    const full = scaleNotes(s.key, s.scale, lo - 2, hi + 2);
    const len = 3 + Math.floor(rng() * (2 + s.density * 5));
    const notes = [];
    let i = Math.floor(pool.length / 3 + rng() * pool.length / 3);
    const BEATS = s.density > 0.6 ? [0.5, 0.5, 1, 1, 1.5, 2] : [1, 1, 1.5, 2, 2, 3];
    for (let n = 0; n < len; n++) {
      const r = rng();
      i += r < 0.4 ? -1 : r < 0.8 ? 1 : r < 0.9 ? -2 : 2;
      i = clamp(i, 0, pool.length - 1);
      const dur = BEATS[Math.floor(rng() * BEATS.length)];
      const midi = pool[i];
      if (dur >= 1.5 && rng() < 0.35) {
        const above = full.find(m => m > midi);
        if (above != null) notes.push({ midi: above, beats: 0.12, vel: 0.45, cut: true });
      }
      notes.push({ midi, beats: dur, vel: 0.55 + rng() * 0.35 });
    }
    // land home: key note or fifth, held
    const homes = pool.filter(m => { const d = (((m - k) % 12) + 12) % 12; return d === 0 || d === 7; });
    const last = notes[notes.length - 1].midi;
    const home = homes.reduce((a, b) => Math.abs(b - last) < Math.abs(a - last) ? b : a, homes[0]);
    notes.push({ midi: home, beats: 3 + Math.floor(rng() * 3), vel: 0.6 });
    return notes;
  }

  /* ---------------- bird calls ---------------- */

  function hash(str) { let h = 2166136261; for (const c of String(str)) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; }
  function seeded(seed) { let x = seed || 1; return () => (x = (Math.imul(x, 48271) % 2147483647 + 2147483647) % 2147483647) / 2147483647; }

  // Each species gets its own call, the same every time: a few chirps, each a sweep between two pitches.
  // Bigger names in the family words get lower, rougher calls (crows, jays, ravens); small ones get high thin ones.
  function birdCall(name, rng) {
    const r = seeded(hash(name) % 2147483646 + 1);
    const low = /crow|raven|jay|magpie|goose|heron|duck|turkey|quail|owl|pigeon|dove|hawk|eagle|gull/i.test(name);
    const owl = /owl|dove|pigeon/i.test(name);
    const base = owl ? 380 + r() * 260 : low ? 900 + r() * 900 : 2200 + r() * 3200;
    const shape = Math.floor(r() * 4);              // 0 rising, 1 falling, 2 trill, 3 two-tone
    const count = owl ? 2 + Math.floor(r() * 3) : shape === 2 ? 6 + Math.floor(r() * 8) : 1 + Math.floor(r() * 4);
    const len = owl ? 0.35 : shape === 2 ? 0.04 + r() * 0.03 : 0.07 + r() * 0.2;
    const gap = owl ? 0.25 : shape === 2 ? 0.02 + r() * 0.02 : 0.05 + r() * 0.18;
    const span = owl ? 0.94 : 0.7 + r() * 0.7;
    const chirps = [];
    for (let n = 0; n < count; n++) {
      let f0 = base, f1 = base * span;
      if (shape === 0) { f0 = base * span; f1 = base; }
      if (shape === 3) { f0 = f1 = n % 2 ? base * span : base; }
      if (shape === 2) { f0 = base * (1 + 0.03 * (n % 2)); f1 = f0 * 0.97; }
      chirps.push({ f0, f1, dur: len, gap, rough: low && !owl });
    }
    // a little variety on each singing, from the caller's own randomness
    if (rng) { const k = 0.97 + rng() * 0.06; chirps.forEach(c => { c.f0 *= k; c.f1 *= k; }); }
    return chirps;
  }
  // Pick a species to sing, weighted by how often it was seen
  function pickBird(list, rng) {
    if (!list || !list.length) return null;
    const total = list.reduce((a, b) => a + Math.sqrt(b.count || 1), 0);
    let x = (rng || Math.random)() * total;
    for (const b of list) { x -= Math.sqrt(b.count || 1); if (x <= 0) return b; }
    return list[list.length - 1];
  }

  /* ---------------- sample moments (when the services can't be reached) ---------------- */
  const SAMPLES = [
    { id: 'storm', name: 'Winter storm, Rogue Valley', place: { name: 'Talent, Oregon', lat: 42.246, lon: -122.788 }, sunAlt: 14, rising: false, season: 0.02,
      weather: { wind: 9, gust: 17, cloud: 100, rain: 3.2, humidity: 93, temp: 7 }, water: { name: 'Bear Creek at Medford', flow: 640, median: 210, km: 9 },
      birds: [['Steller\u2019s jay', 40], ['Acorn woodpecker', 33], ['Dark-eyed junco', 52], ['Spotted towhee', 21], ['American robin', 30], ['Red-tailed hawk', 18], ['Bushtit', 14], ['California scrub-jay', 25]] },
    { id: 'frost', name: 'Clear frosty dawn', place: { name: 'Selma, Oregon', lat: 42.279, lon: -123.616 }, sunAlt: 2, rising: true, season: 0.03,
      weather: { wind: 0.4, gust: 1.2, cloud: 5, rain: 0, humidity: 88, temp: -3 }, water: { name: 'Illinois River near Kerby', flow: 980, median: 1020, km: 12 },
      birds: [['Varied thrush', 22], ['Golden-crowned sparrow', 28], ['Dark-eyed junco', 40], ['Pacific wren', 9], ['Common raven', 26], ['Chestnut-backed chickadee', 15]] },
    { id: 'summer', name: 'Summer afternoon breeze', place: { name: 'Ashland, Oregon', lat: 42.195, lon: -122.709 }, sunAlt: 52, rising: false, season: 0.52,
      weather: { wind: 4.5, gust: 8, cloud: 10, rain: 0, humidity: 25, temp: 31 }, water: { name: 'Ashland Creek', flow: 14, median: 15, km: 2 },
      birds: [['Western tanager', 20], ['Lesser goldfinch', 35], ['Black-headed grosbeak', 24], ['Acorn woodpecker', 30], ['Turkey vulture', 22], ['Lazuli bunting', 12], ['Western wood-pewee', 10]] },
    { id: 'night', name: 'Still night by the river', place: { name: 'Grants Pass, Oregon', lat: 42.439, lon: -123.328 }, sunAlt: -38, rising: false, season: 0.75,
      weather: { wind: 0.8, gust: 2, cloud: 30, rain: 0, humidity: 70, temp: 9 }, water: { name: 'Rogue River at Grants Pass', flow: 1850, median: 1700, km: 1 },
      birds: [['Great horned owl', 8], ['Western screech-owl', 4], ['Great blue heron', 12], ['Common merganser', 15]] },
    { id: 'spring', name: 'Spring morning, birds everywhere', place: { name: 'Jacksonville, Oregon', lat: 42.313, lon: -122.967 }, sunAlt: 18, rising: true, season: 0.35,
      weather: { wind: 2, gust: 4, cloud: 35, rain: 0, humidity: 60, temp: 14 }, water: { name: 'Applegate River near Applegate', flow: 520, median: 470, km: 14 },
      birds: [['House finch', 40], ['American robin', 50], ['Spotted towhee', 30], ['Orange-crowned warbler', 18], ['Bewick\u2019s wren', 22], ['Western bluebird', 25], ['Oak titmouse', 20], ['Tree swallow', 28], ['Red-winged blackbird', 34]] },
    { id: 'abroad', name: 'Windy coast, no river gauge (Ireland)', place: { name: 'Doolin, Ireland', lat: 53.016, lon: -9.377 }, sunAlt: 8, rising: false, season: 0.8,
      weather: { wind: 12, gust: 19, cloud: 85, rain: 0.6, humidity: 90, temp: 11 }, water: null,
      birds: [['Northern fulmar', 12], ['Common raven', 9], ['Eurasian wren', 15], ['European robin', 20], ['Great black-backed gull', 10]] }
  ];
  function sampleNature(id, time) {
    const s = SAMPLES.find(x => x.id === id) || SAMPLES[0];
    return {
      place: s.place, time: time || Date.now(), sunAlt: s.sunAlt, rising: s.rising, season: s.season,
      weather: Object.assign({}, s.weather), water: s.water ? Object.assign({}, s.water) : null,
      birds: s.birds.map(([name, count]) => ({ name, count })), sample: s.name
    };
  }

  const api = { sunAltitude, sunRising, phaseOf, seasonOf, seasonName, warmth, makeData, memoryStore, browserStore, km, inUS, prettyGauge,
    MODES, PENTA, autoTuning, score, scaleNotes, phrase, birdCall, pickBird, hash, seeded, SAMPLES, sampleNature, clamp };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Nature = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
