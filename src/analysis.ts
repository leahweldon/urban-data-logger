//  - reads raw GPS + motion data for session from /urbanData/{sessionId}
//  - reads weather data from /openData/weather
//  - computes distance, speed stats, jerk, risk, driving style, etc.
//  - detects simple driving events (harsh braking, overspeed, sudden slowdown)
//  - fuses in weather to understand conditions during trip
//  - assigns simple data_quality_flag based on distance and GPS sample count
//  - carries through basic metadata (mode, environment) from original logging
//  - writes detailed analysis object to /analysis/{sessionId}
//  - writes compact summary to /sessions/{sessionId} and /sessions_index/{sessionId}
//  - updates a daily summary under /daily_summaries/YYYY-MM-DD


import { get, ref, set, update } from 'firebase/database';
import { db } from './firebase';

const EARTH_RADIUS_KM = 6371;

const ANALYSIS_CONFIG = {
  brakeThresholdMs2: -3,       // harsh braking threshold on ax (m/s^2)
  overspeedKmh: 80,            // overspeed threshold (km/h) for flagging events
  maxSpeedKmhForNorm: 100,     // assumed "max" speed for normalisation
  maxWindMpsForNorm: 20,       // assumed "max" wind for normalisation

  // simple heuristics for data quality classification
  shortDistanceKm: 0.2,        // < 200 m → very short session
  mediumDistanceKm: 1.0,       // < 1 km → medium
  shortGpsPoints: 20,          // very few GPS points
  mediumGpsPoints: 60          // medium-length session
};

//Basic row shapes from Firebase
export interface GpsRow {
  ts: number;
  lat: number;
  lon: number;
  speed_mps: number | null;
}

export interface MotionRow {
  ts: number;
  ax: number | null;
  ay: number | null;
  az: number | null;
}

export interface WeatherRow {
  ts: number;
  lat: number;
  lon: number;
  temp_c: number | null;
  wind_mps: number | null;
  humidity: number | null;
}

// Per-segment analysis between two GPS points
export interface SegmentAnalysis {
  ts_start: number;
  ts_end: number;
  lat_start: number;
  lon_start: number;
  lat_end: number;
  lon_end: number;
  avg_speed_kmh: number;
  temp_c: number | null;
  wind_mps: number | null;
  risk_level: 'low' | 'medium' | 'high';
}

// Simple event representation for the session
export interface DrivingEvent {
  ts: number;
  type: 'harsh_brake' | 'overspeed' | 'sudden_slowdown';
  description: string;
  speed_kmh?: number | null;
}

// Main analysis object, write to /analysis/{sessionId}
export interface AnalysisResult {
  total_distance_km: number;
  avg_speed_kmh: number;
  max_speed_kmh: number;
  hard_brakes: number;
  mean_temp_c: number | null;
  mean_wind_mps: number | null;
  risk_score: number;

  // time spent in each speed regime (seconds)
  stopped_seconds: number;
  slow_seconds: number;
  moving_seconds: number;

  // risk exposure (distance in km and time in sec)
  high_risk_distance_km: number;
  high_risk_time_s: number;
  medium_risk_distance_km: number;
  medium_risk_time_s: number;

  // extra analytics
  avg_jerk: number | null;
  max_jerk: number | null;
  speed_stddev: number | null;
  driving_style_score: number; // 0–100

  // simple correlations
  corr_wind_vs_speed: number | null;
  corr_temp_vs_speed_var: number | null;

  // detected notable events
  events: DrivingEvent[];

  // high-level summary + recs
  insight_summary: string;
  recommendations: string[];

  // Flag for if data ia any good
  data_quality_flag: 'low' | 'medium' | 'high';

  // metadata carried through from original logging
   metadata?: {
    mode_label: string | null;
    environment: string | null;
  };

  segments: SegmentAnalysis[];
  computed_at: string;
  analysis_version: string;
}

//helpers

function toNum(v: any): number | null {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const toRad = (v: number) => (v * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return EARTH_RADIUS_KM * c;
}

function stddev(values: number[]): number | null {
  if (!values.length) return null;
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const varSum = values.reduce((a, b) => a + (b - mean) ** 2, 0);
  return Math.sqrt(varSum / values.length);
}

// Simple Pearson correlation between two arrays of equal length
function correlation(x: (number | null)[], y: (number | null)[]): number | null {
  const xs: number[] = [];
  const ys: number[] = [];
  for (let i = 0; i < x.length; i++) {
    if (x[i] != null && y[i] != null && Number.isFinite(x[i]!) && Number.isFinite(y[i]!)) {
      xs.push(x[i]!);
      ys.push(y[i]!);
    }
  }
  if (xs.length < 2) return null;
  const meanX = xs.reduce((a, b) => a + b, 0) / xs.length;
  const meanY = ys.reduce((a, b) => a + b, 0) / ys.length;
  let num = 0;
  let denX = 0;
  let denY = 0;
  for (let i = 0; i < xs.length; i++) {
    const dx = xs[i] - meanX;
    const dy = ys[i] - meanY;
    num += dx * dy;
    denX += dx * dx;
    denY += dy * dy;
  }
  const den = Math.sqrt(denX * denY);
  if (den === 0) return null;
  return num / den;
}

// Fetching raw data from Firebase
// Load raw GPS and motion rows for session from /urbanData/{sessionId}
// Also trys extract simple metadata (mode_label, environment) from rows
export async function fetchSessionData(sessionId: string): Promise<{
  gps: GpsRow[];
  motion: MotionRow[];
  metadata: { mode_label?: string; environment?: string };
}> {
  const snap = await get(ref(db, `urbanData/${sessionId}`));
  if (!snap.exists()) {
    console.warn('No raw session data found for', sessionId);
    return { gps: [], motion: [], metadata: {} };
  }

  const raw = snap.val() as Record<string, any>;
  const rows = Object.values(raw);

  const gps: GpsRow[] = [];
  const motion: MotionRow[] = [];

  let modeLabel: string | undefined;
  let environment: string | undefined;

  for (const r of rows) {
    const ts = toNum(r.ts);
    if (ts == null) continue;

    if (!modeLabel && typeof r.mode_label === 'string' && r.mode_label.trim() !== '') {
      modeLabel = r.mode_label;
    }
    if (!environment && typeof r.environment === 'string' && r.environment.trim() !== '') {
      environment = r.environment;
    }

    if (r.type === 'gps') {
      const lat = toNum(r.lat);
      const lon = toNum(r.lon);
      const spd = toNum(r.speed_mps);
      if (lat != null && lon != null) {
        gps.push({ ts, lat, lon, speed_mps: spd });
      }
    } else if (r.type === 'motion') {
      motion.push({
        ts,
        ax: toNum(r.ax),
        ay: toNum(r.ay),
        az: toNum(r.az),
      });
    }
  }

  gps.sort((a, b) => a.ts - b.ts);
  motion.sort((a, b) => a.ts - b.ts);

  return {
    gps,
    motion,
    metadata: {
      mode_label: modeLabel,
      environment,
    },
  };
}

// Load all weather rows from /openData/weather
export async function fetchWeatherData(): Promise<WeatherRow[]> {
  const snap = await get(ref(db, 'openData/weather'));
  if (!snap.exists()) return [];
  const raw = snap.val() as Record<string, any>;
  const rows = Object.values(raw);

  const weather: WeatherRow[] = [];
  for (const r of rows) {
    const ts = toNum(r.ts);
    const lat = toNum(r.lat);
    const lon = toNum(r.lon);
    if (ts == null || lat == null || lon == null) continue;
    weather.push({
      ts,
      lat,
      lon,
      temp_c: toNum(r.temp_c),
      wind_mps: toNum(r.wind_mps),
      humidity: toNum(r.humidity),
    });
  }
  weather.sort((a, b) => a.ts - b.ts);
  return weather;
}


// Simple nearest-neighbour lookup, given a timestamp, find closest weather record in time
function findNearestWeather(ts: number, weather: WeatherRow[]): WeatherRow | null {
  if (!weather.length) return null;
  let best: WeatherRow | null = null;
  let bestDiff = Infinity;
  for (const w of weather) {
    const diff = Math.abs(w.ts - ts);
    if (diff < bestDiff) {
      bestDiff = diff;
      best = w;
    }
  }
  return best;
}

//Core segment + risk computation
function computeSegments(
  gps: GpsRow[],
  motion: MotionRow[],
  weather: WeatherRow[]
): {
  segments: SegmentAnalysis[];
  totalDistanceKm: number;
  avgSpeedKmh: number;
  maxSpeedKmh: number;
  hardBrakes: number;
  meanTempC: number | null;
  meanWindMps: number | null;
  riskScore: number;
  stoppedSeconds: number;
  slowSeconds: number;
  movingSeconds: number;
  highRiskDistanceKm: number;
  highRiskTimeS: number;
  mediumRiskDistanceKm: number;
  mediumRiskTimeS: number;
  avgJerk: number | null;
  maxJerk: number | null;
  speedStddev: number | null;
  corrWindVsSpeed: number | null;
  corrTempVsSpeedVar: number | null;
  events: DrivingEvent[];
  drivingStyleScore: number;
} {
  const segments: SegmentAnalysis[] = [];
  const events: DrivingEvent[] = [];

  let totalDistanceKm = 0;
  const speedsKmh: number[] = [];
  const temps: number[] = [];
  const winds: number[] = [];

  // jerk calculations from motion stream
  const jerkValues: number[] = [];
  const motionSorted = [...motion].sort((a, b) => a.ts - b.ts);
  for (let i = 1; i < motionSorted.length; i++) {
    const prev = motionSorted[i - 1];
    const curr = motionSorted[i];
    if (prev.ax == null || curr.ax == null) continue;
    const dt = (curr.ts - prev.ts) / 1000;
    if (dt <= 0) continue;
    const jerk = Math.abs(curr.ax - prev.ax) / dt; // 1D jerk estimate
    if (Number.isFinite(jerk)) {
      jerkValues.push(jerk);
    }
  }

  // harsh braking based on acceleration threshold
  let hardBrakes = 0;
  for (const m of motionSorted) {
    if (m.ax != null && m.ax < ANALYSIS_CONFIG.brakeThresholdMs2) {
      hardBrakes++;
      events.push({
        ts: m.ts,
        type: 'harsh_brake',
        description: 'Harsh braking event detected (ax below threshold).',
      });
    }
  }

  // time spent in diff speed regimes
  let stoppedSeconds = 0;
  let slowSeconds = 0;
  let movingSeconds = 0;

  // risk exposure
  let highRiskDistanceKm = 0;
  let highRiskTimeS = 0;
  let mediumRiskDistanceKm = 0;
  let mediumRiskTimeS = 0;

  const speedForCorr: number[] = [];
  const windForCorr: number[] = [];
  const tempForVar: number[] = [];

  for (let i = 1; i < gps.length; i++) {
  const prev = gps[i - 1];
  const curr = gps[i];
  const dt = (curr.ts - prev.ts) / 1000; // seconds
  if (dt <= 0) continue;

  const dKm = haversineKm(prev.lat, prev.lon, curr.lat, curr.lon);
  const avgSpeedKmh = dKm / (dt / 3600);

  // Guard against obviously impossible values caused by GPS jitter
  // (e.g. sitting at a desk while GPS coordinates wander slightly)
  // If implies >130 km/h or a negative value, treat it as noise
  if (!Number.isFinite(avgSpeedKmh) || avgSpeedKmh < 0 || avgSpeedKmh > 130) {
    continue;
  }

  totalDistanceKm += dKm;
  speedsKmh.push(avgSpeedKmh);

    // classify speed regime
    if (avgSpeedKmh < 1) {
      stoppedSeconds += dt;
    } else if (avgSpeedKmh < 10) {
      slowSeconds += dt;
    } else {
      movingSeconds += dt;
    }

    // overspeed / sudden slowdown detection
    const prevSpeedKmh = speedsKmh.length >= 2 ? speedsKmh[speedsKmh.length - 2] : avgSpeedKmh;
    const speedDiff = avgSpeedKmh - prevSpeedKmh;
    if (avgSpeedKmh > ANALYSIS_CONFIG.overspeedKmh) {
      events.push({
        ts: curr.ts,
        type: 'overspeed',
        description: `Speed exceeded ${ANALYSIS_CONFIG.overspeedKmh} km/h.`,
        speed_kmh: avgSpeedKmh,
      });
    }
    if (speedDiff < -20) {
      events.push({
        ts: curr.ts,
        type: 'sudden_slowdown',
        description: 'Sudden drop in speed detected.',
        speed_kmh: avgSpeedKmh,
      });
    }

    // weather at mid-point
    const midTs = prev.ts + (curr.ts - prev.ts) / 2;
    const w = findNearestWeather(midTs, weather);
    const temp_c = w?.temp_c ?? null;
    const wind_mps = w?.wind_mps ?? null;

    if (temp_c != null) {
      temps.push(temp_c);
      tempForVar.push(temp_c);
    }
    if (wind_mps != null) {
      winds.push(wind_mps);
      windForCorr.push(wind_mps);
    } else {
      windForCorr.push(0);
    }
    speedForCorr.push(avgSpeedKmh);

    // risk calculation combining speed, wind, and breaking
    const normSpeed = Math.min(avgSpeedKmh / ANALYSIS_CONFIG.maxSpeedKmhForNorm, 1);
    const normWind = Math.min((wind_mps ?? 0) / ANALYSIS_CONFIG.maxWindMpsForNorm, 1);
    const brakeFactor = hardBrakes > 0 ? 1 : 0;

    const risk =
      0.5 * normSpeed +
      0.3 * normWind +
      0.2 * brakeFactor;

    let riskLevel: 'low' | 'medium' | 'high';
    if (risk < 0.33) riskLevel = 'low';
    else if (risk < 0.66) riskLevel = 'medium';
    else riskLevel = 'high';

    if (riskLevel === 'high') {
      highRiskDistanceKm += dKm;
      highRiskTimeS += dt;
    } else if (riskLevel === 'medium') {
      mediumRiskDistanceKm += dKm;
      mediumRiskTimeS += dt;
    }

    segments.push({
      ts_start: prev.ts,
      ts_end: curr.ts,
      lat_start: prev.lat,
      lon_start: prev.lon,
      lat_end: curr.lat,
      lon_end: curr.lon,
      avg_speed_kmh: avgSpeedKmh,
      temp_c,
      wind_mps,
      risk_level: riskLevel,
    });
  }

  const avgSpeedKmh = speedsKmh.length
    ? speedsKmh.reduce((a, b) => a + b, 0) / speedsKmh.length
    : 0;
  const maxSpeedKmh = speedsKmh.length ? Math.max(...speedsKmh) : 0;

  const meanTempC = temps.length ? temps.reduce((a, b) => a + b, 0) / temps.length : null;
  const meanWindMps = winds.length ? winds.reduce((a, b) => a + b, 0) / winds.length : null;

  const avgJerk = jerkValues.length ? jerkValues.reduce((a, b) => a + b, 0) / jerkValues.length : null;
  const maxJerk = jerkValues.length ? Math.max(...jerkValues) : null;

  const speedStddev = stddev(speedsKmh);

  const corrWindVsSpeed = correlation(windForCorr, speedForCorr);
  const corrTempVsSpeedVar = correlation(tempForVar, speedsKmh);

  const riskNumeric: number[] = segments.map(s =>
    s.risk_level === 'low' ? 0 :
    s.risk_level === 'medium' ? 0.5 : 1
  );
  const riskScore = riskNumeric.length
    ? riskNumeric.reduce((a, b) => a + b, 0) / riskNumeric.length
    : 0;

  // Driving style score (0–100)
  let styleScore = 100;
  if (hardBrakes > 0) styleScore -= Math.min(hardBrakes * 3, 30);
  if (avgJerk != null) styleScore -= Math.min(avgJerk * 5, 20);
  if (speedStddev != null) styleScore -= Math.min(speedStddev / 2, 20);
  if (styleScore < 0) styleScore = 0;
  if (styleScore > 100) styleScore = 100;

  return {
    segments,
    totalDistanceKm,
    avgSpeedKmh,
    maxSpeedKmh,
    hardBrakes,
    meanTempC,
    meanWindMps,
    riskScore,
    stoppedSeconds,
    slowSeconds,
    movingSeconds,
    highRiskDistanceKm,
    highRiskTimeS,
    mediumRiskDistanceKm,
    mediumRiskTimeS,
    avgJerk,
    maxJerk,
    speedStddev,
    corrWindVsSpeed,
    corrTempVsSpeedVar,
    events,
    drivingStyleScore: styleScore,
  };
}

// Insight summary + recs

function buildInsightSummary(res: AnalysisResult): string {
  const parts: string[] = [];
  parts.push(
    `This session covered ${res.total_distance_km.toFixed(2)} km ` +
    `with an average speed of ${res.avg_speed_kmh.toFixed(1)} km/h ` +
    `and a maximum of ${res.max_speed_kmh.toFixed(1)} km/h.`
  );
  parts.push(
    `You spent ${Math.round(res.stopped_seconds)} seconds stopped, ` +
    `${Math.round(res.slow_seconds)} seconds at low speed, and ` +
    `${Math.round(res.moving_seconds)} seconds moving above 10 km/h.`
  );
  if (res.mean_temp_c != null || res.mean_wind_mps != null) {
    parts.push(
      `Typical weather during the journey was around ` +
      (res.mean_temp_c != null ? `${res.mean_temp_c.toFixed(1)}°C` : 'unknown temperature') +
      (res.mean_wind_mps != null ? ` with wind speeds near ${res.mean_wind_mps.toFixed(1)} m/s.` : '.')
    );
  }
  if (res.hard_brakes > 0) {
    parts.push(`There were ${res.hard_brakes} harsh braking events recorded.`);
  }
  if (res.high_risk_distance_km > 0) {
    parts.push(
      `Approximately ${res.high_risk_distance_km.toFixed(2)} km were classified as high-risk segments ` +
      `based on speed, wind and braking behaviour.`
    );
  }
  parts.push(
    `Your overall driving style score for this session was ` +
    `${res.driving_style_score.toFixed(0)} out of 100.`
  );
  parts.push(
    `Data quality for this session was assessed as "${res.data_quality_flag}".`
  );
  return parts.join(' ');
}

function buildRecommendations(res: AnalysisResult): string[] {
  const recs: string[] = [];

  if (res.hard_brakes > 3) {
    recs.push('Consider braking more gradually to reduce harsh braking events.');
  }

  if (res.max_speed_kmh > ANALYSIS_CONFIG.overspeedKmh) {
    recs.push(`Peak speeds were relatively high; moderating top speed (above ${ANALYSIS_CONFIG.overspeedKmh} km/h) could improve safety.`);
  }

  if (res.high_risk_distance_km > res.total_distance_km * 0.25) {
    recs.push('A significant share of the journey fell into high-risk conditions. You may want to slow down in strong winds or poor visibility.');
  }

  if (res.driving_style_score < 60) {
    recs.push('The driving style score suggests there is room to smooth out acceleration and braking.');
  }

  if (res.data_quality_flag === 'low') {
    recs.push('Data quality for this session is low (short or sparse). Treat the results with caution.');
  }

  if (!recs.length) {
    recs.push('This session appears generally safe and consistent with smooth driving behaviour.');
  }

  return recs;
}

// simple data quality flag for session
function classifyDataQuality(totalDistanceKm: number, gpsCount: number): 'low' | 'medium' | 'high' {
  if (totalDistanceKm < ANALYSIS_CONFIG.shortDistanceKm || gpsCount < ANALYSIS_CONFIG.shortGpsPoints) {
    return 'low';
  }
  if (totalDistanceKm < ANALYSIS_CONFIG.mediumDistanceKm || gpsCount < ANALYSIS_CONFIG.mediumGpsPoints) {
    return 'medium';
  }
  return 'high';
}

// analysis for one session and write to Firebase

export async function runAnalysisForSession(sessionId: string): Promise<AnalysisResult | null> {
  const { gps, motion, metadata } = await fetchSessionData(sessionId);
  if (!gps.length) {
    console.warn('No GPS data for session', sessionId);
    return null;
  }

  const weather = await fetchWeatherData();
  const {
    segments,
    totalDistanceKm,
    avgSpeedKmh,
    maxSpeedKmh,
    hardBrakes,
    meanTempC,
    meanWindMps,
    riskScore,
    stoppedSeconds,
    slowSeconds,
    movingSeconds,
    highRiskDistanceKm,
    highRiskTimeS,
    mediumRiskDistanceKm,
    mediumRiskTimeS,
    avgJerk,
    maxJerk,
    speedStddev,
    corrWindVsSpeed,
    corrTempVsSpeedVar,
    events,
    drivingStyleScore,
  } = computeSegments(gps, motion, weather);

  const dataQualityFlag = classifyDataQuality(totalDistanceKm, gps.length);

  const baseResult: AnalysisResult = {
    total_distance_km: totalDistanceKm,
    avg_speed_kmh: avgSpeedKmh,
    max_speed_kmh: maxSpeedKmh,
    hard_brakes: hardBrakes,
    mean_temp_c: meanTempC,
    mean_wind_mps: meanWindMps,
    risk_score: riskScore,
    stopped_seconds: stoppedSeconds,
    slow_seconds: slowSeconds,
    moving_seconds: movingSeconds,
    high_risk_distance_km: highRiskDistanceKm,
    high_risk_time_s: highRiskTimeS,
    medium_risk_distance_km: mediumRiskDistanceKm,
    medium_risk_time_s: mediumRiskTimeS,
    avg_jerk: avgJerk,
    max_jerk: maxJerk,
    speed_stddev: speedStddev,
    driving_style_score: drivingStyleScore,
    corr_wind_vs_speed: corrWindVsSpeed,
    corr_temp_vs_speed_var: corrTempVsSpeedVar,
    events,
    insight_summary: '',
    recommendations: [],
    data_quality_flag: dataQualityFlag,
    metadata: {
      mode_label: metadata.mode_label ?? null,
      environment: metadata.environment ?? null,
    },
    segments,
    computed_at: new Date().toISOString(),
    analysis_version: '1.1',
  };

  baseResult.insight_summary = buildInsightSummary(baseResult);
  baseResult.recommendations = buildRecommendations(baseResult);

  // full analysis object
  await set(ref(db, `analysis/${sessionId}`), baseResult);

  // Compute time-based info for summaries
  const startTs = gps[0].ts;
  const endTs = gps[gps.length - 1].ts;
  const durationS = (endTs - startTs) / 1000;

  const sessionSummary = {
    start_ts: startTs,
    end_ts: endTs,
    duration_s: durationS,
    total_distance_km: totalDistanceKm,
    avg_speed_kmh: avgSpeedKmh,
    max_speed_kmh: maxSpeedKmh,
    hard_brakes: hardBrakes,
    risk_score: riskScore,
    driving_style_score: drivingStyleScore,
    data_quality_flag: dataQualityFlag,
    mode_label: metadata.mode_label ?? null,
    environment: metadata.environment ?? null,
  };

  // /sessions/{sessionId} – detailed summary for session
  await set(ref(db, `sessions/${sessionId}`), sessionSummary);

  // /sessions_index/{sessionId} 
  await update(ref(db, 'sessions_index'), {
    [sessionId]: {
      start_ts: startTs,
      risk_score: riskScore,
      total_distance_km: totalDistanceKm,
      data_quality_flag: dataQualityFlag,
    },
  });

  // daily summary so the dashboard can show "per-day" totals
  const dayKey = new Date(startTs).toISOString().slice(0, 10); // YYYY-MM-DD
  const dailyRef = ref(db, `daily_summaries/${dayKey}`);
  const dailySnap = await get(dailyRef);
  const existing = dailySnap.exists() ? (dailySnap.val() as any) : null;

  const dailyUpdate = {
    sessions: (existing?.sessions ?? 0) + 1,
    total_distance_km: (existing?.total_distance_km ?? 0) + totalDistanceKm,
    avg_risk_score: existing
      ? ((existing.avg_risk_score ?? 0) * (existing.sessions ?? 0) + riskScore) /
        ((existing.sessions ?? 0) + 1)
      : riskScore,
  };

  await set(dailyRef, dailyUpdate);

  return baseResult;
}
