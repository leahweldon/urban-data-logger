# Urban Data Logger

**Record GPS and motion data on a phone, add live weather, and analyse each journey on an interactive dashboard.**

[![CI](https://github.com/leahweldon/urban-data-logger/actions/workflows/ci.yml/badge.svg)](https://github.com/leahweldon/urban-data-logger/actions/workflows/ci.yml)
[![Live demo](https://img.shields.io/badge/live%20demo-open-a5452f)](https://leahweldon.github.io/urban-data-logger/)
![Vue 3](https://img.shields.io/badge/Vue-3-42b883)
![TypeScript](https://img.shields.io/badge/TypeScript-5-3178c6)
![Firebase](https://img.shields.io/badge/Firebase-Realtime%20Database-ffca28)

**[Open the live demo →](https://leahweldon.github.io/urban-data-logger/)** It runs entirely in your browser, with three simulated journeys around Dublin already loaded and analysed.

[![The dashboard in the live demo: a drive, a cycle and a walk, with route risk maps, insights, speed charts and detected events](docs/assets/dashboard.gif)](https://leahweldon.github.io/urban-data-logger/)

I built Urban Data Logger over a semester for **CS7NS4 Urban Computing** at Trinity College Dublin. It grew in three stages: a phone sensor logger, then cloud storage with weather data, and finally an analysis engine and dashboard.

## Features

- **Phone logging.** GPS and accelerometer readings from the browser's Geolocation and DeviceMotion APIs, at configurable sampling rates. A live map and charts update as you record.
- **Live weather.** Current temperature and wind from the [Open-Meteo](https://open-meteo.com/) API, sampled every two minutes alongside the journey.
- **Cloud sessions.** Each recording is stored in Firebase Realtime Database as a session of timestamped readings.
- **Journey analysis** ([`src/analysis.ts`](src/analysis.ts)):
  - Haversine distances between GPS fixes, with average and peak speed;
  - time spent stopped, slow and moving;
  - GPS jitter filtering;
  - event detection for harsh braking, sudden slowdowns and overspeed;
  - jerk from successive acceleration samples;
  - each segment matched to the nearest weather observation in time;
  - per-segment risk levels, a driving-style score, a data-quality rating and a written summary with recommendations.
- **Dashboard** ([`src/Dashboard.vue`](src/Dashboard.vue)):
  - a session list and a daily overview;
  - a Leaflet route map with segments coloured by risk;
  - Chart.js speed and time-in-state charts;
  - the event log.

## How it works

```mermaid
flowchart LR
    S[Phone sensors] --> L[Logger]
    W[Open-Meteo] --> L
    L --> DB[(Firebase Realtime Database)]
    DB --> A[Analysis engine]
    A --> DB
    DB --> D[Dashboard]
```

The analysis runs in the browser. It reads a session's raw readings and the weather observations, then writes the results back to the database:

| Path | Contents |
|---|---|
| `urbanData/{sessionId}` | Raw GPS and motion rows, as recorded |
| `openData/weather` | Weather observations from Open-Meteo |
| `analysis/{sessionId}` | Full analysis: segments, events, scores, summary |
| `sessions/{sessionId}`, `sessions_index` | Compact summaries for the session list |
| `daily_summaries/{YYYY-MM-DD}` | Sessions, distance and average risk per day |

## The live demo

The demo is the real app with one substitution: `firebase/database` is replaced by a small in-memory version ([`src/demo/memory-db.ts`](src/demo/memory-db.ts)) that implements the same functions. The Logger, the analysis engine and the Dashboard run unchanged on top of it.

On start-up, [`src/demo/journeys.ts`](src/demo/journeys.ts) simulates three journeys and runs them through the analysis engine, exactly as the Logger's **Run Analysis** button does:

- a walk along the Liffey quays;
- a cycle through the Phoenix Park;
- a drive across the north city.

![Three demo journeys in Dublin and their speed profiles](docs/assets/demo-journeys.png)

Each journey follows a real street route. A simple motion model accelerates, stops at junctions and brakes hard at chosen points, with seeded sensor noise, so every build produces the same data. On a phone, you can also record your own journey in the demo. It stays in the browser tab and disappears when you close it.

The switch happens in [`vite.config.ts`](vite.config.ts). Without Firebase settings, or with `--mode demo`, the build uses the in-memory database. With a `.env.local`, it connects to Firebase.

## Running it

```bash
npm ci
npm run demo        # the self-contained demo at http://localhost:5173
npm test            # 24 tests: analysis engine, database stand-in, demo data
npm run typecheck
```

To connect it to your own Firebase project:

```bash
cp .env.example .env.local   # then add your project's web settings
npm run dev
```

Location and motion sensors need HTTPS (or `localhost`) and a phone or tablet. On iOS, motion access is granted from the **Enable Sensors** button. See [SECURITY.md](SECURITY.md) before connecting a real database.

## Tests

[`tests/`](tests) uses Vitest and runs against the in-memory database:

- **[`analysis.test.ts`](tests/analysis.test.ts).** Synthetic sessions with known answers:
  - a 1 km line at 36 km/h measures 1.00 km at 36 km/h;
  - speed is split correctly into stopped, slow and moving;
  - a 5 km GPS jump is filtered out;
  - braking thresholds count exactly the samples below −3 m/s²;
  - a 60 → 30 km/h drop is flagged at the right timestamp;
  - weather is matched to segments;
  - session summaries, the index and daily totals are written correctly.
- **[`memory-db.test.ts`](tests/memory-db.test.ts).** Reads, writes, multi-path updates, deletes and time-ordered push keys behave like Realtime Database.
- **[`demo.test.ts`](tests/demo.test.ts).** The demo journeys are deterministic, cover their full routes, move at believable speeds for each mode and produce events only on the drive.

CI type-checks, tests and builds on every push. Each push to `main` also deploys the demo to GitHub Pages.

## Project structure

```text
src/
├── App.vue            # Home, Logger and Dashboard views
├── LoggerView.vue     # Sensor logging, live map and charts, weather
├── analysis.ts        # Journey analysis engine
├── Dashboard.vue      # Session list, map, charts, insights, events
├── firebase.ts        # Firebase client, configured from .env.local
└── demo/              # In-memory database, simulated journeys, demo banner
tests/                 # Vitest suites
docs/assets/           # README figures
```

## How it was built

The app developed across three individual assignments. The version submitted at each stage is kept in my [College repository](https://github.com/leahweldon/College/tree/main/College/Year-5/CS7NS4%20-%20Urban-Computing):

| Stage | Added |
|---|---|
| [Assignment 2 · Sensor data collection](https://github.com/leahweldon/College/tree/main/College/Year-5/CS7NS4%20-%20Urban-Computing/02-Sensor-Data-Collection) | Geolocation and motion logging, live charts and map, CSV export |
| [Assignment 3 · Cloud data ingestion](https://github.com/leahweldon/College/tree/main/College/Year-5/CS7NS4%20-%20Urban-Computing/03-Cloud-Data-Ingestion) | Firebase sessions and Open-Meteo weather |
| [Assignment 4 · Urban mobility analytics](https://github.com/leahweldon/College/tree/main/College/Year-5/CS7NS4%20-%20Urban-Computing/04-Urban-Mobility-Analytics) | Analysis engine and dashboard: this repository |

**Changes since submission:**
- Firebase settings are read from environment variables.
- The dashboard now draws its map and charts once the page has finished loading.
- The demo mode, tests, CI and Pages deployment are new.

## Privacy

Location traces can reveal where someone lives, works and goes, so this repository contains no real recordings, routes or Firebase settings. The demo journeys are simulated. [SECURITY.md](SECURITY.md) covers how the app handles data and what a public deployment would need.

## Credits

- Built with [Vue](https://vuejs.org/), [Vite](https://vitejs.dev/), [Firebase](https://firebase.google.com/), [Leaflet](https://leafletjs.com/) and [Chart.js](https://www.chartjs.org/).
- Weather from [Open-Meteo](https://open-meteo.com/).
- Map tiles and the demo route geometry © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors. The routes were generated with the [FOSSGIS OSRM](https://routing.openstreetmap.de/) routing service.

## Licence

[MIT](LICENSE) © Leah Weldon
