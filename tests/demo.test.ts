import { get, ref } from 'firebase/database';
import { beforeAll, describe, expect, it } from 'vitest';
import type { AnalysisResult } from '../src/analysis';
import { JOURNEYS, routeLength, simulateJourney } from '../src/demo/journeys';
import { resetMemoryDatabase } from '../src/demo/memory-db';
import routes from '../src/demo/routes.json';
import { seedDemo } from '../src/demo/seed';
import { db } from '../src/firebase';

let ids: string[] = [];
const analyses: Record<string, AnalysisResult> = {};

beforeAll(async () => {
  resetMemoryDatabase();
  ids = await seedDemo();
  for (const [i, spec] of JOURNEYS.entries()) {
    analyses[spec.id] = (await get(ref(db, `analysis/${ids[i]}`))).val();
  }
});

describe('demo journeys', () => {
  it('are generated identically every time', () => {
    const a = simulateJourney(JOURNEYS[0]);
    const b = simulateJourney(JOURNEYS[0]);
    expect(a).toEqual(b);
  });

  it('are all indexed for the dashboard', async () => {
    const index = (await get(ref(db, 'sessions_index'))).val();
    expect(Object.keys(index).sort()).toEqual([...ids].sort());
  });

  it('cover their full routes', () => {
    for (const spec of JOURNEYS) {
      const km = routeLength(routes[spec.route] as [number, number][]) / 1000;
      expect(analyses[spec.id].total_distance_km).toBeGreaterThan(km * 0.97);
      expect(analyses[spec.id].total_distance_km).toBeLessThan(km * 1.05);
    }
  });

  it('move at believable speeds for each mode', () => {
    expect(analyses.walk.avg_speed_kmh).toBeGreaterThan(3);
    expect(analyses.walk.avg_speed_kmh).toBeLessThan(6.5);
    expect(analyses.cycle.avg_speed_kmh).toBeGreaterThan(10);
    expect(analyses.cycle.avg_speed_kmh).toBeLessThan(22);
    expect(analyses.drive.max_speed_kmh).toBeGreaterThan(50);
    expect(analyses.drive.max_speed_kmh).toBeLessThan(75);
  });

  it('only show braking events on the drive', () => {
    expect(analyses.walk.hard_brakes).toBe(0);
    expect(analyses.cycle.hard_brakes).toBe(0);
    expect(analyses.drive.hard_brakes).toBeGreaterThan(0);
    expect(analyses.drive.events.some(e => e.type === 'sudden_slowdown')).toBe(true);
  });

  it('are rated high quality', () => {
    for (const spec of JOURNEYS) expect(analyses[spec.id].data_quality_flag).toBe('high');
  });
});
