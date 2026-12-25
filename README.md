# Field Radio

Ambient music made from the outdoors where you are. The weather, the nearest river, the birds seen nearby, the sun's height and the season shape three things: a drone on the open strings of a fiddle tuning, a slow wandering tune, and bird calls. A painted landscape shows what is driving the sound, and the lines at the top say why it sounds the way it does.

Built Dec 24-25, 2026, on the drone generator's engine (`engine.js` is a copy of `drone-generator/app/engine.js`).

## What drives what

- **Sun and season:** how high the sun is, less under cloud, sets brightness. Brightness picks the mode on a ladder (minor, dorian, mixolydian, major), the drone's tone, and the tune's register. Night switches the drone to hum and organ sounds and slows it down. Season adds warmth and density; summer is busier than winter. Southern places get their own seasons.
- **Tuning:** Auto picks one by season and hour (dead man's DDAD on winter nights, cross G on winter days, calico at spring dawn, AEAE in summer and so on), or choose any of the 11 from the drone generator. Each open string is a drone voice in just intonation.
- **Wind:** wind speed sets how far the drone voices wander, how fast, how much they beat, and how loud the wind noise is. Gusts swell and sweep the wind noise across the stereo field and sway the grass.
- **Water:** the nearest USGS gauge that reports flow, within about 40 km. Its size (cfs on a log scale) and how high it runs against its own past week set the rushing and babbling layer. Outside the US, or with no gauge near, the only water is rain.
- **Rain and snow:** rain adds a hiss and single drops, shifts the drone toward reed sounds and darkens it. Snow makes the room bigger.
- **Birds:** species seen on iNaturalist within 25 miles in the last two weeks. Each species has its own call, the same every time (jays and crows rough and lower, owls low and slow, small birds high and quick); commoner birds sing more. How often they sing follows the dawn chorus: most at first light, little at night, less in wind and rain.
- **The tune:** short fiddle-ish phrases in the five-note set of the current mode, mostly steps with an occasional leap, a cut on some long notes, late vibrato, and always landing on the key note or its fifth. Busier in summer and wind.
- **Intensity** makes the tune and birds come more often and the drone move more. **Sleep** fades out over the last minute. **Turn the weather by hand** lets you set wind, gusts, rain, river, birds, hour, month and cloud yourself.

## Data and limits

- Open-Meteo forecast and geocoding, no key: weather cached 20 minutes per place.
- USGS Water Data APIs (`api.waterdata.usgs.gov/ogcapi/v1`, the same newer service the river app uses; the old `waterservices` is being shut down): nearest gauge cached a week, latest flow 15 minutes, the week's median 6 hours.
- iNaturalist species counts: cached 6 hours, requests spaced over a second apart.
- Everything is kept in `localStorage` under `fieldradio.`, so it opens offline with the last readings. If nothing can be reached, it plays a sample moment.

## Files

- `index.html` page and styles; `app.js` controls, readings and the picture; `nature.js` sun, data, the score, phrases, bird calls; `sound.js` the sound layers; `engine.js` the drone engine
- `sw.js`, `manifest.webmanifest`, `icon.svg`, `fonts/` offline use and home-screen icon on GitHub Pages
- `test/`: `node test/test_nature.js`, `node test/test_sound.js`, and `node test/test_page.js` with jsdom installed

## Put it on GitHub Pages

The claude.ai preview can't reach the weather, river or bird services or ask where you are, so there it plays sample moments and the by-hand weather. Live readings need it on your own site:

1. In this repository, Settings > Pages > Deploy from a branch > `main` / root > Save.
2. After a minute it's at `https://mgilvryallen.github.io/field-radio/`. On the iPhone, open it in Safari, Share > Add to Home Screen.

## Tested and not tested

Tested here, with no speakers: the sun against known altitudes, the data layer against canned answers (caching, stale fallback, nearest live gauge, no gauge search outside the US), every sample moment's score and why lines, 1,200 generated phrases (every note in the mode, landing home), bird calls, and 25 simulated minutes of the whole sound engine through spring, storm and night against a stand-in AudioContext that rejects bad values. The page was driven in a simulated browser with the services blocked and with canned answers.

Not tested: how any of it sounds (the mix between drone, wind, water, tune and birds is a first guess), the real services' answers, iPhone audio with the silent switch, screen wake, and the offline worker.
