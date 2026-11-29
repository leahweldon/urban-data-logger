import { get, ref } from 'firebase/database';
import { beforeEach, describe, expect, it } from 'vitest';
import { runAnalysisForSession } from '../src/analysis';
import { resetMemoryDatabase } from '../src/demo/memory-db';
import { db } from '../src/firebase';
import { T0, steady, writeSession, writeWeather } from './helpers';

beforeEach(() => resetMemoryDatabase());

describe('distance and speed', () => {
  it('measures a 1 km straight line at 36 km/h', async () => {
    await writeSession('s', steady(36, 100));
    const a = (await runAnalysisForSession('s'))!;
    expect(a.total_distance_km).toBeCloseTo(1.0, 2);
    expect(a.avg_speed_kmh).toBeCloseTo(36, 1);
    expect(a.max_speed_kmh).toBeCloseTo(36, 1);
    expect(a.segments).toHaveLength(100);
  });

  it('splits time into stopped, slow and moving', async () => {
    const gps = [
      ...steady(0, 30, 1, 0, 0), // 30 s stopped
      ...steady(5, 60, 1, 31, 0).slice(1), // 59 s walking
      ...steady(30, 60, 1, 91, (5 / 3.6) * 60).slice(1), // 59 s at 30 km/h
    ];
    await writeSession('s', gps);
    const a = (await runAnalysisForSession('s'))!;
    expect(a.stopped_seconds).toBe(30);
    expect(a.slow_seconds).toBeGreaterThanOrEqual(58);
    expect(a.moving_seconds).toBeGreaterThanOrEqual(58);
  });

  it('ignores GPS jumps that imply more than 130 km/h', async () => {
    const gps = steady(18, 60);
    gps.splice(30, 0, { t: 29.5, north: 5000 }); // a 5 km jump in half a second
    gps[31] = { ...gps[31] };
    await writeSession('s', gps);
    const a = (await runAnalysisForSession('s'))!;
    expect(a.max_speed_kmh).toBeLessThan(20);
  });
});

describe('event detection', () => {
  it('counts motion samples below -3 m/s² as harsh braking, and nothing above', async () => {
    const motion = [
      { t: 1, ax: -2.9 },
      { t: 2, ax: -3.1 },
      { t: 3, ax: -6 },
      { t: 4, ax: 1.5 },
    ];
    await writeSession('s', steady(30, 60), motion);
    const a = (await runAnalysisForSession('s'))!;
    expect(a.hard_brakes).toBe(2);
    expect(a.events.filter(e => e.type === 'harsh_brake')).toHaveLength(2);
  });

  it('flags a speed drop of more than 20 km/h between fixes', async () => {
    const fast = steady(60, 20);
    const last = fast[fast.length - 1];
    const slow = steady(30, 20, 1, last.t, last.north).slice(1);
    await writeSession('s', [...fast, ...slow]);
    const a = (await runAnalysisForSession('s'))!;
    const slowdowns = a.events.filter(e => e.type === 'sudden_slowdown');
    expect(slowdowns).toHaveLength(1);
    expect(slowdowns[0].ts).toBe(T0 + (last.t + 1) * 1000);
  });

  it('flags speeds above 80 km/h', async () => {
    await writeSession('s', steady(90, 10));
    const a = (await runAnalysisForSession('s'))!;
    expect(a.events.filter(e => e.type === 'overspeed')).toHaveLength(10);
  });
});

describe('weather fusion and scoring', () => {
  it('attaches the nearest weather observation to each segment', async () => {
    await writeWeather(9.5, 6);
    await writeSession('s', steady(20, 30));
    const a = (await runAnalysisForSession('s'))!;
    expect(a.mean_temp_c).toBe(9.5);
    expect(a.mean_wind_mps).toBe(6);
    expect(a.segments.every(s => s.temp_c === 9.5)).toBe(true);
  });

  it('rates short or sparse sessions as low quality', async () => {
    await writeSession('short', steady(5, 30));
    await writeSession('long', steady(30, 200));
    expect((await runAnalysisForSession('short'))!.data_quality_flag).toBe('low');
    expect((await runAnalysisForSession('long'))!.data_quality_flag).toBe('high');
  });

  it('keeps the driving-style score between 0 and 100', async () => {
    const motion = Array.from({ length: 40 }, (_, i) => ({ t: i, ax: i % 2 ? -8 : 8 }));
    await writeSession('s', steady(50, 40), motion);
    const a = (await runAnalysisForSession('s'))!;
    expect(a.driving_style_score).toBeGreaterThanOrEqual(0);
    expect(a.driving_style_score).toBeLessThanOrEqual(100);
    expect(a.driving_style_score).toBeLessThan(50);
  });
});

describe('what gets written back', () => {
  it('stores the analysis, the session summary, the index entry and a daily total', async () => {
    await writeSession('one', steady(30, 120));
    await writeSession('two', steady(30, 60));
    await runAnalysisForSession('one');
    await runAnalysisForSession('two');

    expect((await get(ref(db, 'analysis/one'))).exists()).toBe(true);
    expect((await get(ref(db, 'sessions/two'))).val().duration_s).toBe(60);
    expect(Object.keys((await get(ref(db, 'sessions_index'))).val())).toEqual(['one', 'two']);

    const day = (await get(ref(db, `daily_summaries/${new Date(T0).toISOString().slice(0, 10)}`))).val();
    expect(day.sessions).toBe(2);
    expect(day.total_distance_km).toBeCloseTo(1.5, 2);
  });

  it('carries the mode and environment through from the recording', async () => {
    await writeSession('s', steady(30, 60), [], { mode_label: 'cycling', environment: 'park' });
    const a = (await runAnalysisForSession('s'))!;
    expect(a.metadata).toEqual({ mode_label: 'cycling', environment: 'park' });
  });

  it('returns null when a session has no GPS fixes', async () => {
    await writeSession('s', [], [{ t: 0, ax: 0 }]);
    expect(await runAnalysisForSession('s')).toBeNull();
  });
});
