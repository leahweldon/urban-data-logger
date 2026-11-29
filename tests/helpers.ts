import { ref, set } from 'firebase/database';
import { db } from '../src/firebase';

export const T0 = Date.parse('2025-11-12T10:00:00Z');

/** Metres → degrees of latitude. */
export const metresToLat = (m: number) => m / 111_195;

export interface GpsPoint {
  t: number; // seconds after T0
  north: number; // metres north of the start
}

/** Writes a session of GPS points due north of a fixed start, plus motion rows. */
export async function writeSession(
  sessionId: string,
  gps: GpsPoint[],
  motion: { t: number; ax: number }[] = [],
  extra: Record<string, unknown> = { mode_label: 'test', environment: 'lab' },
) {
  const rows: Record<string, unknown> = {};
  gps.forEach((p, i) => {
    rows[`g${i}`] = {
      type: 'gps',
      ts: T0 + p.t * 1000,
      lat: 53.35 + metresToLat(p.north),
      lon: -6.26,
      speed_mps: '',
      ...extra,
    };
  });
  motion.forEach((m, i) => {
    rows[`m${i}`] = { type: 'motion', ts: T0 + m.t * 1000, ax: m.ax.toFixed(3), ay: '0', az: '0', ...extra };
  });
  await set(ref(db, `urbanData/${sessionId}`), rows);
}

export async function writeWeather(temp_c: number, wind_mps: number) {
  await set(ref(db, 'openData/weather'), {
    w0: { ts: T0, lat: 53.35, lon: -6.26, temp_c, wind_mps },
  });
}

/** Constant speed northwards: `kmh` for `seconds`, one point per `step` seconds. */
export function steady(kmh: number, seconds: number, step = 1, startT = 0, startNorth = 0): GpsPoint[] {
  const out: GpsPoint[] = [];
  for (let t = 0; t <= seconds; t += step) out.push({ t: startT + t, north: startNorth + (kmh / 3.6) * t });
  return out;
}
