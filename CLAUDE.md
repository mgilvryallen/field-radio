# Keeping the front page current

This app is one of the apps on https://mgilvryallen.github.io/ (repo `mgilvryallen/mgilvryallen.github.io`).
The front page shows the `description` in this app's `manifest.webmanifest`, read live, so the
manifest is where this app describes itself to the world.

Whenever a change adds, removes or renames something a person using the app would notice, update
in the same commit: `description` in `manifest.webmanifest`, the matching `<meta name="description">`
in `index.html`, and the README's feature list.

# How it's built

- `engine.js` is a copy of the drone generator's engine; `sound.js` builds its settings from the score and adds wind, water, rain, the tune and bird calls on the same bus.
- `nature.js` holds the data layer (Open-Meteo, USGS `api.waterdata.usgs.gov/ogcapi/v1`, iNaturalist) with `localStorage` caching under `fieldradio.`, and the mapping from readings to the score. The old `waterservices.usgs.gov` is being shut down; don't go back to it.
- Tests: `node test/test_nature.js`, `node test/test_sound.js`, `node test/test_page.js` (needs jsdom).
- `sw.js` caches only this app's own files. Bump `CACHE` when files are added or removed.
