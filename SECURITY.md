# Security and privacy

Urban Data Logger records location, motion and timing data from a phone. That data is personal: a location trace can reveal where someone lives, works and goes, even with their name removed.

## What this repository contains

- No real GPS or motion recordings, route screenshots or videos.
- No device or participant identifiers.
- No Firebase project settings. `.env.local` is excluded by `.gitignore`.
- The demo journeys in [`src/demo/`](src/demo) are simulated along public streets.

## The live demo

The demo build replaces Firebase with an in-memory database inside the browser tab. Anything recorded in the demo is never sent anywhere, and it's gone when the tab closes. The only network requests are for map tiles (OpenStreetMap) and, while recording, the current weather (Open-Meteo).

## Connecting your own Firebase project

```bash
cp .env.example .env.local
```

Use a separate project for development. Every `VITE_` variable is compiled into the browser bundle, so these settings identify the project but don't protect it. Never put service-account keys or other secrets in them.

Access control has to be enforced by Firebase itself. Before recording real journeys you'd need:

- Firebase Authentication, so every reading belongs to a signed-in user;
- Realtime Database Security Rules that only let users read and write their own sessions, and validate the shape of each write;
- a retention and deletion policy, and the recorded person's informed consent;
- App Check or similar abuse protection for a public deployment.

## Browser permissions

Location and motion access needs HTTPS (or `localhost`) and the user's permission. On iOS, motion access is requested from the **Enable Sensors** button.

## Reporting a problem

Please open an issue, or contact me through my GitHub profile for anything sensitive.
