// Synthetic journeys for the live demo.
//
// Each journey follows a real street route (route geometry © OpenStreetMap
// contributors, ODbL, via the FOSSGIS OSRM routing service) and is turned into
// the same GPS and motion rows the Logger records on a phone: a simple vehicle
// model accelerates towards a target speed, stops at junctions, and brakes hard
// at a few chosen points, with small sensor noise from a seeded generator.
// No real person's movements are involved.

import routes from './routes.json';

export type Mode = 'walking' | 'cycling' | 'driving';
export type LatLon = [number, number];

export interface Row {
  type: 'gps' | 'motion';
  ts: number;
  ts_iso: string;
  device_id: string;
  user_id: string;
  session_id: string;
  mode_label: Mode;
  environment: string;
  notes: string;
  lat: number | '';
  lon: number | '';
  accuracy_m: number | '';
  speed_mps: number | '';
  heading_deg: number | '';
  ax: string;
  ay: string;
  az: string;
}

export interface WeatherObservation {
  ts: number;
  lat: number;
  lon: number;
  temp_c: number;
  wind_mps: number;
  source: string;
}

interface Profile {
  /** target cruising speed (km/h) as a function of route progress 0–1 */
  cruiseKmh: (progress: number) => number;
  accelMs2: number;
  decelMs2: number;
  /** route progress points where the traveller stops, and for how long (s) */
  stops: [number, number][];
  /** route progress points where the traveller brakes sharply */
  hardBrakes: number[];
  gpsIntervalS: number;
  motionIntervalS: number;
  gpsJitterM: number;
  motionNoise: number;
}

export interface JourneySpec {
  id: string;
  route: keyof typeof routes;
  mode: Mode;
  environment: string;
  notes: string;
  start: string; // ISO time
  seed: number;
}

export const JOURNEYS: JourneySpec[] = [
  {
    id: 'walk',
    route: 'walk',
    mode: 'walking',
    environment: 'urban',
    notes: 'Along the Liffey quays, Heuston to the Custom House',
    start: '2025-11-12T09:05:00Z',
    seed: 11,
  },
  {
    id: 'cycle',
    route: 'cycle',
    mode: 'cycling',
    environment: 'park',
    notes: 'Parkgate Street through the Phoenix Park',
    start: '2025-11-12T13:40:00Z',
    seed: 23,
  },
  {
    id: 'drive',
    route: 'drive',
    mode: 'driving',
    environment: 'urban',
    notes: 'North inner city to Santry',
    start: '2025-11-14T17:20:00Z',
    seed: 37,
  },
];

const PROFILES: Record<Mode, Profile> = {
  walking: {
    cruiseKmh: () => 5.1,
    accelMs2: 0.6,
    decelMs2: 0.8,
    stops: [[0.18, 28], [0.47, 35], [0.74, 22]],
    hardBrakes: [],
    gpsIntervalS: 2,
    motionIntervalS: 1,
    gpsJitterM: 0.4,
    motionNoise: 0.35,
  },
  cycling: {
    cruiseKmh: p => (p > 0.3 && p < 0.8 ? 19 : 15),
    accelMs2: 0.8,
    decelMs2: 1.4,
    stops: [[0.12, 32], [0.27, 18], [0.86, 40]],
    hardBrakes: [],
    gpsIntervalS: 2,
    motionIntervalS: 1,
    gpsJitterM: 0.5,
    motionNoise: 0.3,
  },
  driving: {
    cruiseKmh: p => (p < 0.15 ? 28 : p < 0.35 ? 42 : p < 0.62 ? 58 : p < 0.85 ? 46 : 32),
    accelMs2: 1.6,
    decelMs2: 2.2,
    stops: [[0.07, 24], [0.21, 38], [0.33, 30], [0.66, 41], [0.9, 27]],
    hardBrakes: [0.48, 0.77],
    gpsIntervalS: 1,
    motionIntervalS: 0.5,
    gpsJitterM: 0.3,
    motionNoise: 0.2,
  },
};

// Small, seeded pseudo-random generator so every demo build is identical.
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gaussian(rand: () => number): number {
  const u = Math.max(rand(), 1e-12);
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rand());
}

const R = 6371000;
const rad = (d: number) => (d * Math.PI) / 180;

function distanceM(a: LatLon, b: LatLon): number {
  const dLat = rad(b[0] - a[0]);
  const dLon = rad(b[1] - a[1]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

function bearingDeg(a: LatLon, b: LatLon): number {
  const y = Math.sin(rad(b[1] - a[1])) * Math.cos(rad(b[0]));
  const x =
    Math.cos(rad(a[0])) * Math.sin(rad(b[0])) -
    Math.sin(rad(a[0])) * Math.cos(rad(b[0])) * Math.cos(rad(b[1] - a[1]));
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

/** Position and heading at a distance along a polyline. */
function locate(path: LatLon[], cumulative: number[], d: number): { at: LatLon; heading: number } {
  let i = 1;
  while (i < cumulative.length - 1 && cumulative[i] < d) i++;
  const a = path[i - 1];
  const b = path[i];
  const span = cumulative[i] - cumulative[i - 1] || 1;
  const f = Math.min(Math.max((d - cumulative[i - 1]) / span, 0), 1);
  return { at: [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f], heading: bearingDeg(a, b) };
}

export function routeLength(route: LatLon[]): number {
  let total = 0;
  for (let i = 1; i < route.length; i++) total += distanceM(route[i - 1], route[i]);
  return total;
}

export function simulateJourney(spec: JourneySpec): { sessionId: string; rows: Row[] } {
  const profile = PROFILES[spec.mode];
  const path = (routes[spec.route] as LatLon[]).filter(
    (p, i, all) => i === 0 || p[0] !== all[i - 1][0] || p[1] !== all[i - 1][1],
  );
  const cumulative = [0];
  for (let i = 1; i < path.length; i++) cumulative.push(cumulative[i - 1] + distanceM(path[i - 1], path[i]));
  const total = cumulative[cumulative.length - 1];

  const rand = mulberry32(spec.seed);
  const startTs = Date.parse(spec.start);
  const sessionId = `sess-${startTs}`;
  const deviceId = `demo-device-${spec.id}`;
  const rows: Row[] = [];

  const base = (type: Row['type'], ts: number) => ({
    type,
    ts,
    ts_iso: new Date(ts).toISOString(),
    device_id: deviceId,
    user_id: 'demo',
    session_id: sessionId,
    mode_label: spec.mode,
    environment: spec.environment,
    notes: spec.notes,
  });

  const dt = 0.1; // simulation step (s)
  let t = 0;
  let d = 0;
  let v = 0; // m/s
  let accel = 0;
  let stopIndex = 0;
  let stoppedFor = 0;
  let braking = 0; // seconds of hard braking left
  const pendingBrakes = [...profile.hardBrakes];
  let nextGps = 0;
  let nextMotion = 0;
  let wobble = 0;

  while (d < total && t < 4 * 3600) {
    const progress = d / total;
    const stop = profile.stops[stopIndex];
    const distanceToStop = stop ? stop[0] * total - d : Infinity;

    // smooth random variation in pace
    wobble += (gaussian(rand) * 0.15 - wobble * 0.05) * dt;
    let target = (profile.cruiseKmh(progress) / 3.6) * (1 + wobble);

    // slow down in time for the next stop, then wait there
    const brakingDistance = (v * v) / (2 * profile.decelMs2) + 1;
    if (stop && distanceToStop <= brakingDistance) target = distanceToStop > 2 && v < 0.5 ? 0.5 : 0;
    if (stop && distanceToStop <= 2 && v < 0.5) {
      stoppedFor += dt;
      v = 0;
      if (stoppedFor >= stop[1]) {
        stopIndex++;
        stoppedFor = 0;
      }
    }

    if (pendingBrakes.length && progress >= pendingBrakes[0] && v > 8) {
      pendingBrakes.shift();
      braking = 1.6;
    }

    let newV: number;
    if (braking > 0) {
      braking -= dt;
      newV = Math.max(v - 7.2 * dt, 2);
    } else if (target > v) {
      newV = Math.min(v + profile.accelMs2 * dt, target);
    } else {
      newV = Math.max(v - profile.decelMs2 * dt, target);
    }
    accel = (newV - v) / dt;
    v = newV;
    d = Math.min(d + v * dt, total);
    t += dt;

    if (t >= nextMotion) {
      nextMotion += profile.motionIntervalS;
      const n = profile.motionNoise;
      rows.push({
        ...base('motion', Math.round(startTs + t * 1000)),
        lat: '',
        lon: '',
        accuracy_m: '',
        speed_mps: '',
        heading_deg: '',
        ax: (accel + gaussian(rand) * n).toFixed(6),
        ay: (gaussian(rand) * n).toFixed(6),
        az: (gaussian(rand) * n).toFixed(6),
      });
    }

    if (t >= nextGps) {
      nextGps += profile.gpsIntervalS;
      const { at, heading } = locate(path, cumulative, d);
      const j = profile.gpsJitterM;
      const lat = at[0] + (gaussian(rand) * j) / 111320;
      const lon = at[1] + (gaussian(rand) * j) / (111320 * Math.cos(rad(at[0])));
      rows.push({
        ...base('gps', Math.round(startTs + t * 1000)),
        lat: Number(lat.toFixed(6)),
        lon: Number(lon.toFixed(6)),
        accuracy_m: Number((4 + rand() * 4).toFixed(1)),
        speed_mps: Number(Math.max(v + gaussian(rand) * 0.2, 0).toFixed(2)),
        heading_deg: Number(heading.toFixed(1)),
        ax: '',
        ay: '',
        az: '',
      });
    }
  }

  return { sessionId, rows };
}

/** Weather observations every ten minutes through each demo day. */
export function weatherObservations(): WeatherObservation[] {
  const rand = mulberry32(7);
  const out: WeatherObservation[] = [];
  for (const day of ['2025-11-12', '2025-11-14']) {
    const dayStart = Date.parse(`${day}T07:00:00Z`);
    for (let m = 0; m <= 13 * 60; m += 10) {
      const hour = 7 + m / 60;
      out.push({
        ts: dayStart + m * 60_000,
        lat: 53.35,
        lon: -6.26,
        temp_c: Number((6.5 + 4.5 * Math.sin(((hour - 8) / 12) * Math.PI) + gaussian(rand) * 0.2).toFixed(1)),
        wind_mps: Number((4.5 + 2.5 * Math.sin(((hour - 6) / 9) * Math.PI) + gaussian(rand) * 0.4).toFixed(1)),
        source: 'demo',
      });
    }
  }
  return out;
}
