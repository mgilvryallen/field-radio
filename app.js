/* Field Radio: controls, live readings and the picture. */
{
  const N = window.Nature, D = window.Drone, S = window.Sound;
  const $ = id => document.getElementById(id);
  const store = N.browserStore('fieldradio.');
  const data = N.makeData({ store });
  const prefs = Object.assign({ tuning: 'auto', intensity: 0.6, volume: 0.7, sleep: 0 }, store.get('prefs') || {});
  let place = store.get('place');          // { name, region, lat, lon }
  let nature = null;                       // last reading (live, sample or by hand)
  let mode = 'live';                       // live | sample | hand
  let sampleId = null;
  let sc = null;                           // current score
  const events = [];                       // birds and notes for the picture
  let gustPulse = 0;

  const radio = new S.FieldRadio({ onEvent: e => onSound(e) });

  /* ---------- controls ---------- */
  $('tuning').insertAdjacentHTML('beforeend', D.TUNINGS.map(t => `<option value="${t.id}">${t.name}</option>`).join(''));
  $('tuning').value = prefs.tuning; $('intensity').value = prefs.intensity; $('volume').value = prefs.volume; $('sleep').value = prefs.sleep;
  radio.setVolume(+prefs.volume);
  const savePrefs = () => store.set('prefs', prefs);
  $('tuning').addEventListener('change', e => { prefs.tuning = e.target.value; savePrefs(); rescore(); });
  $('intensity').addEventListener('input', e => { prefs.intensity = +e.target.value; savePrefs(); rescore(); });
  $('volume').addEventListener('input', e => { prefs.volume = +e.target.value; savePrefs(); radio.setVolume(prefs.volume); });

  let sleepTimer = null, sleepEnds = 0;
  function armSleep() {
    clearTimeout(sleepTimer); sleepEnds = 0;
    const min = +prefs.sleep;
    if (!min || !radio.running) return;
    sleepEnds = Date.now() + min * 60e3;
    sleepTimer = setTimeout(() => radio.fadeOut(60, () => { setPlaying(false); sleepEnds = 0; }), Math.max(0, min * 60e3 - 60e3));
  }
  $('sleep').addEventListener('change', e => { prefs.sleep = +e.target.value; savePrefs(); armSleep(); });

  let wake = null;
  async function keepAwake(on) {
    try { if (on && navigator.wakeLock && !wake) wake = await navigator.wakeLock.request('screen'); else if (!on && wake) { await wake.release(); wake = null; } } catch (e) { wake = null; }
  }
  function setPlaying(on) { $('play').textContent = on ? 'Stop' : 'Play'; $('play').classList.toggle('on', on); keepAwake(on); }
  $('play').addEventListener('click', async () => {
    if (radio.running) { radio.stop(1.2); clearTimeout(sleepTimer); sleepEnds = 0; setPlaying(false); return; }
    if (!sc) { if (!place) openSheet(); else await refresh(); if (!sc) useSample('storm', true); }
    try { await radio.start(); setPlaying(true); armSleep(); }
    catch (e) { $('note').textContent = 'This browser wouldn\u2019t start the sound: ' + e.message; }
  });

  /* ---------- places ---------- */
  function openSheet() { $('sheet').classList.add('open'); setTimeout(() => $('q').focus(), 50); }
  function closeSheet() { $('sheet').classList.remove('open'); }
  $('place').addEventListener('click', openSheet);
  $('close').addEventListener('click', closeSheet);
  $('sheet').addEventListener('click', e => { if (e.target === $('sheet')) closeSheet(); });
  addEventListener('keydown', e => { if (e.key === 'Escape') closeSheet(); });
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  let found = [];
  $('search').addEventListener('submit', async e => {
    e.preventDefault();
    $('results').innerHTML = '<li><small>Looking\u2026</small></li>';
    try {
      found = await data.places($('q').value);
      $('results').innerHTML = found.length ? found.map((p, i) => `<li><button type="button" data-i="${i}">${esc(p.name)} <small>${esc(p.region)}</small></button></li>`).join('')
        : '<li><small>No place by that name.</small></li>';
    } catch (err) { $('results').innerHTML = '<li><small>The place search can\u2019t be reached from here. Try a sample moment below.</small></li>'; }
  });
  $('results').addEventListener('click', e => { const b = e.target.closest('button'); if (b) choosePlace(found[+b.dataset.i]); });
  $('near').addEventListener('click', () => {
    if (!navigator.geolocation) { $('results').innerHTML = '<li><small>This browser can\u2019t share where you are.</small></li>'; return; }
    $('results').innerHTML = '<li><small>Finding you\u2026</small></li>';
    navigator.geolocation.getCurrentPosition(
      pos => choosePlace({ name: 'Near me', region: '', lat: pos.coords.latitude, lon: pos.coords.longitude }),
      () => { $('results').innerHTML = '<li><small>Location isn\u2019t available here. Search for a place instead.</small></li>'; },
      { maximumAge: 30 * 60e3, timeout: 15000 });
  });
  $('samples').innerHTML = N.SAMPLES.map(s => `<li><button type="button" data-id="${s.id}">${esc(s.name)}</button></li>`).join('');
  $('samples').addEventListener('click', e => { const b = e.target.closest('button'); if (b) { useSample(b.dataset.id); closeSheet(); } });

  function choosePlace(p) {
    place = { name: p.name, region: p.region || '', lat: p.lat, lon: p.lon };
    store.set('place', place);
    mode = 'live'; closeSheet(); refresh();
  }
  function useSample(id, quiet) {
    mode = 'sample'; sampleId = id;
    nature = N.sampleNature(id);
    if (!quiet) $('note').textContent = 'Sample moment: ' + nature.sample + '. Choose a place for live readings.';
    $('place').textContent = nature.place.name.split(',')[0];
    rescore();
  }

  /* ---------- live readings ---------- */
  let busy = false;
  async function refresh() {
    if (mode !== 'live' || !place || busy) return;
    busy = true;
    $('place').textContent = place.name;
    try {
      const r = await data.read(place);
      if (r.failed === 3 && !r.weather) {
        $('note').textContent = 'The weather, river and bird services can\u2019t be reached from this page, so here\u2019s a sample moment. On your own site it reads them live.';
        busy = false; useSample(sampleId || 'storm', true); return;
      }
      nature = { place, time: Date.now(), weather: r.weather, water: r.water, birds: r.birds || [] };
      const missing = [!r.weather && 'weather', r.birds == null && 'birds'].filter(Boolean);
      $('note').textContent = missing.length ? `Couldn\u2019t read the ${missing.join(' or ')} just now; using what came through.` : (r.weather && r.weather.stale ? 'Showing the last readings; the weather service didn\u2019t answer.' : '');
      rescore();
    } finally { busy = false; }
  }
  setInterval(refresh, 10 * 60e3);
  setInterval(() => { if (nature && mode !== 'hand') { nature.time = Date.now(); if (mode === 'sample') { /* samples keep their sun */ } rescore(); } }, 60e3);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });

  function rescore() {
    if (!nature) return;
    const n = mode === 'live' ? Object.assign({}, nature, { time: Date.now() }) : nature;
    sc = N.score(n, prefs);
    radio.setScore(sc);
    document.body.classList.toggle('night', sc.sunAlt < -4 || (sc.sunAlt < 4 && sc.cloud > 0.7));
    $('why').innerHTML = sc.why.map(l => `<li>${esc(l)}</li>`).join('');
    document.querySelector('meta[name=theme-color]').content = skyAt(sc)[0];
  }

  /* ---------- by hand ---------- */
  const H = ['wind', 'gust', 'rain', 'water', 'birds', 'hour', 'month', 'cloud'];
  $('h-month').value = new Date().getMonth();
  $('h-hour').value = new Date().getHours();
  H.forEach(k => $('h-' + k).addEventListener('input', fromHand));
  function fromHand() {
    const v = k => +$('h-' + k).value;
    const p = place || (nature && nature.place) || { name: 'Talent, Oregon', lat: 42.246, lon: -122.788 };
    const y = new Date().getFullYear();
    // the chosen hour on the 15th of the chosen month, in the place's own sun time
    const t = Date.UTC(y, v('month'), 15, 0, 0) + (v('hour') - p.lon / 15) * 3600e3;
    const pool = (nature && nature.birds && nature.birds.length ? nature.birds : N.sampleNature('spring').birds.concat(N.sampleNature('storm').birds));
    const wv = v('water');
    nature = {
      place: p, time: t,
      weather: { wind: v('wind'), gust: v('wind') + v('gust'), rain: v('rain'), cloud: v('cloud'), humidity: 60 },
      water: wv > 0.02 ? { name: (nature && nature.water && nature.water.name) || 'The creek', flow: Math.round(10 ** (wv * 4.3)), median: Math.round(10 ** (wv * 4.3)), km: 1 } : null,
      birds: pool.slice(0, v('birds'))
    };
    mode = 'hand';
    $('handnote').textContent = 'Playing your weather, not the live readings.';
    rescore();
  }
  $('live').addEventListener('click', () => {
    $('handnote').textContent = '';
    if (place) { mode = 'live'; refresh(); } else useSample(sampleId || 'storm');
  });

  /* ---------- the picture ---------- */
  const cv = $('scene'), cx = cv.getContext('2d');
  let W = 0, Ht = 0, dpr = 1;
  function size() { dpr = Math.min(2, devicePixelRatio || 1); W = innerWidth; Ht = innerHeight; cv.width = W * dpr; cv.height = Ht * dpr; cx.setTransform(dpr, 0, 0, dpr, 0, 0); }
  addEventListener('resize', size); size();
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;

  const mix = (a, b, t) => { const p = x => [1, 3, 5].map(i => parseInt(x.slice(i, i + 2), 16)); const A = p(a), B = p(b); return '#' + A.map((v, i) => Math.round(v + (B[i] - v) * t).toString(16).padStart(2, '0')).join(''); };
  // Sky colours, top and bottom, from the sun's height and the cloud
  function skyAt(s) {
    const a = s.sunAlt;
    let top, bot;
    if (a < -12) { top = '#141c2e'; bot = '#26324a'; }
    else if (a < 0) { const t = (a + 12) / 12; top = mix('#141c2e', '#5a6a8e', t); bot = mix('#26324a', '#f0a27a', t); }
    else if (a < 12) { const t = a / 12; top = mix('#5a6a8e', '#8fb6d4', t); bot = mix('#f0a27a', '#f2e6cf', t); }
    else { top = '#8fb6d4'; bot = '#eef0e4'; }
    const grey = s.cloud * 0.6;
    const g = a < -6 ? '#2a2f3a' : '#a9adb3';
    return [mix(top, g, grey), mix(bot, g, grey * 0.8)];
  }
  function hillColor(s, far) {
    const warm = N.warmth(s.season), sn = s.seasonName;
    let c = sn === 'winter' ? '#6f7f78' : sn === 'spring' ? '#7f9a5a' : sn === 'summer' ? '#b39a5a' : '#9a7a4e';
    if (far) c = mix(c, skyAt(s)[1], 0.45);
    const night = N.clamp((-s.sunAlt + 2) / 14, 0, 0.82);
    return mix(c, '#0e1320', night - warm * 0.05);
  }
  function onSound(e) {
    if (e.type === 'bird') events.push({ type: 'bird', name: e.name, x: 0.12 + Math.random() * 0.76, y: 0.22 + Math.random() * 0.3, far: e.far, t: performance.now() });
    else if (e.type === 'note' && !e.cut) events.push({ type: 'note', midi: e.midi, t: performance.now() + Math.max(0, (e.at - radio.ctx.currentTime) * 1000), dur: e.dur });
    else if (e.type === 'gust') gustPulse = Math.max(gustPulse, e.amt);
    if (events.length > 80) events.splice(0, events.length - 80);
  }
  const ridge = (seed, x, amp) => Math.sin(x * 0.006 + seed) * amp + Math.sin(x * 0.017 + seed * 2) * amp * 0.4 + Math.sin(x * 0.041 + seed * 3) * amp * 0.15;
  let last = performance.now(), sway = 0, flow = 0, drops = [];
  function frame(now) {
    const dt = Math.min(0.1, (now - last) / 1000); last = now;
    if (!sc) { cx.fillStyle = '#26324a'; cx.fillRect(0, 0, W, Ht); requestAnimationFrame(frame); return; }
    const s = sc, k = reduce ? 0.15 : 1;
    gustPulse = Math.max(0, gustPulse - dt * 0.25);
    sway += dt * k * (0.6 + s.windAmt * 2.5);
    flow += dt * k * (10 + s.waterAmt * 60);
    const [top, bot] = skyAt(s);
    const g = cx.createLinearGradient(0, 0, 0, Ht * 0.75); g.addColorStop(0, top); g.addColorStop(1, bot);
    cx.fillStyle = g; cx.fillRect(0, 0, W, Ht);
    // stars at night
    if (s.sunAlt < -8 && s.cloud < 0.8) {
      cx.fillStyle = `rgba(255,250,235,${0.6 * (1 - s.cloud)})`;
      for (let i = 0; i < 70; i++) { const x = (N.hash('s' + i) % 1000) / 1000 * W, y = (N.hash('y' + i) % 1000) / 1000 * Ht * 0.5; cx.fillRect(x, y, 1.3, 1.3); }
    }
    // the sun (or a soft moon-glow at night) on its arc
    const lt = new Date(s.time), hr = (lt.getUTCHours() + lt.getUTCMinutes() / 60 + s.place.lon / 15 + 24) % 24;
    const sx = W * (0.1 + 0.8 * Math.min(1, ((hr - 6 + 24) % 24) / 12)), sy = Ht * (0.62 - N.clamp(s.sunAlt, -10, 70) / 70 * 0.5);
    if (s.sunAlt > -6) { cx.fillStyle = `rgba(255,236,196,${0.85 - s.cloud * 0.55})`; cx.beginPath(); cx.arc(sx, sy, 22, 0, 7); cx.fill(); }
    // clouds drifting with the wind
    const nc = Math.round(s.cloud * 9);
    for (let i = 0; i < nc; i++) {
      const cxp = ((N.hash('c' + i) % 1000) / 1000 * (W + 300) + sway * (8 + i * 3)) % (W + 300) - 150, cy = Ht * (0.08 + (i % 4) * 0.07);
      cx.fillStyle = s.sunAlt < -6 ? 'rgba(70,78,96,.45)' : 'rgba(250,250,248,.55)';
      cx.beginPath(); cx.ellipse(cxp, cy, 90 + (i % 3) * 30, 18 + (i % 2) * 8, 0, 0, 7); cx.fill();
    }
    // hills
    for (const [seed, base, amp, far] of [[1.3, 0.58, 34, true], [4.1, 0.68, 26, false]]) {
      cx.fillStyle = hillColor(s, far); cx.beginPath(); cx.moveTo(0, Ht);
      for (let x = 0; x <= W; x += 8) cx.lineTo(x, Ht * base + ridge(seed, x, amp));
      cx.lineTo(W, Ht); cx.fill();
      if (s.snow > 0 || (s.seasonName === 'winter' && far && s.place.lat > 40)) { cx.strokeStyle = 'rgba(255,255,255,.35)'; cx.lineWidth = 3; cx.beginPath(); for (let x = 0; x <= W; x += 8) cx.lineTo(x, Ht * base + ridge(seed, x, amp) + 2); cx.stroke(); }
    }
    // water: a band of moving ripple lines along the bottom
    const waterH = s.waterAmt > 0 ? Ht * (0.05 + s.waterAmt * 0.07) : s.rainAmt > 0.3 ? Ht * 0.03 : 0;
    const wy = Ht * 0.84 - waterH;
    if (waterH > 0) {
      cx.fillStyle = mix(skyAt(s)[0], '#2f4a5c', 0.55); cx.fillRect(0, wy, W, waterH + 4);
      cx.strokeStyle = 'rgba(240,244,248,.35)'; cx.lineWidth = 1.2;
      for (let i = 0; i < 18; i++) {
        const y = wy + 4 + (i % 6) * waterH / 6, x = ((N.hash('r' + i) % 1000) / 1000 * W + flow * (0.6 + (i % 3) * 0.3)) % (W + 80) - 40;
        cx.beginPath(); cx.moveTo(x, y); cx.lineTo(x + 18 + (i % 4) * 10, y); cx.stroke();
      }
    }
    // grass in front, swaying with the wind and the gusts
    const lean = (s.windAmt * 0.5 + gustPulse * 0.6);
    cx.strokeStyle = hillColor(s, false); cx.fillStyle = cx.strokeStyle;
    cx.fillRect(0, Ht * 0.84, W, Ht * 0.16);
    cx.strokeStyle = mix(hillColor(s, false), '#000000', 0.25); cx.lineWidth = 1.4;
    for (let x = 0; x < W; x += 7) {
      const h = 16 + (N.hash('g' + x) % 22), b = Math.sin(sway + x * 0.02) * (0.15 + s.windAmt * 0.4) + lean;
      cx.beginPath(); cx.moveTo(x, Ht * 0.86); cx.quadraticCurveTo(x + b * h * 0.4, Ht * 0.86 - h * 0.6, x + b * h, Ht * 0.86 - h); cx.stroke();
    }
    // rain streaks
    if (s.rainAmt > 0.02) {
      const want = Math.round(s.rainAmt * 140);
      while (drops.length < want) drops.push({ x: Math.random() * W, y: Math.random() * Ht });
      drops.length = Math.min(drops.length, want);
      cx.strokeStyle = 'rgba(220,228,240,.35)'; cx.lineWidth = 1;
      const slant = s.windAmt * 0.5;
      for (const d of drops) {
        d.y += dt * 600 * k; d.x += dt * 600 * slant * k;
        if (d.y > Ht) { d.y = -10; d.x = Math.random() * W; }
        cx.beginPath(); cx.moveTo(d.x, d.y); cx.lineTo(d.x - slant * 10, d.y - 10); cx.stroke();
      }
    } else drops = [];
    // birds singing (a small flying mark and its name) and the tune's notes (rising points of light)
    const nowp = performance.now();
    cx.textAlign = 'center'; cx.font = '13px "Lumios Typewriter", Georgia, serif';
    for (let i = events.length - 1; i >= 0; i--) {
      const e = events[i], age = (nowp - e.t) / 1000;
      if (age < 0) continue;
      if (e.type === 'bird') {
        if (age > 6) { events.splice(i, 1); continue; }
        const a = Math.min(1, age * 3) * (1 - age / 6), x = e.x * W + age * 10, y = e.y * Ht - age * 4, sz = 5 + e.far * 4;
        const ink = document.body.classList.contains('night') ? '241,236,230' : '43,52,64';
        cx.strokeStyle = `rgba(${ink},${a})`; cx.lineWidth = 1.6;
        const flap = Math.sin(age * 9) * 0.5;
        cx.beginPath(); cx.moveTo(x - sz, y - sz * (0.3 + flap)); cx.quadraticCurveTo(x - sz * 0.4, y - sz * 0.1, x, y); cx.quadraticCurveTo(x + sz * 0.4, y - sz * 0.1, x + sz, y - sz * (0.3 + flap)); cx.stroke();
        cx.fillStyle = `rgba(${ink},${a * 0.9})`; cx.fillText(e.name, x, y + 18);
      } else {
        const life = 3 + e.dur;
        if (age > life) { events.splice(i, 1); continue; }
        const a = Math.min(1, age * 4) * (1 - age / life), x = W * (0.2 + ((e.midi - 50) / 36) * 0.6), y = wy - 20 - age * 22;
        cx.fillStyle = `rgba(255,224,170,${a * 0.85})`; cx.beginPath(); cx.arc(x, y, 3 + Math.min(3, e.dur), 0, 7); cx.fill();
      }
    }
    // sleep countdown
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);

  /* ---------- start ---------- */
  if (place) refresh(); else { useSample('storm', true); $('note').textContent = 'A sample moment to start. Tap the place name to choose where to listen.'; }
  if ('serviceWorker' in navigator && location.protocol === 'https:' && !/claude|claudeusercontent/.test(location.host)) navigator.serviceWorker.register('sw.js').catch(() => {});
}
