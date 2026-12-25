// Caches only this app's own files, so it opens offline; readings come back from localStorage.
const CACHE = 'field-radio-1';
const FILES = ['./', 'index.html', 'engine.js', 'nature.js', 'sound.js', 'app.js', 'icon.svg', 'manifest.webmanifest', 'fonts/LumiosTypewriter-Old.ttf'];
self.addEventListener('install', e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (u.origin !== location.origin) return;            // weather, river and bird requests go straight out
  e.respondWith(caches.match(e.request).then(r => r || fetch(e.request)));
});
