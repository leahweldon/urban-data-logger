// Fills the in-memory database with the demo journeys, then runs the real
// analysis engine over them, exactly as the Logger's "Run Analysis" button does.

import { ref, set } from 'firebase/database';
import { runAnalysisForSession } from '../analysis';
import { db } from '../firebase';
import { JOURNEYS, simulateJourney, weatherObservations } from './journeys';

export async function seedDemo(): Promise<string[]> {
  const weather: Record<string, unknown> = {};
  weatherObservations().forEach((w, i) => (weather[`w${String(i).padStart(4, '0')}`] = w));
  await set(ref(db, 'openData/weather'), weather);

  const ids: string[] = [];
  for (const spec of JOURNEYS) {
    const { sessionId, rows } = simulateJourney(spec);
    const keyed: Record<string, unknown> = {};
    rows.forEach((r, i) => (keyed[`r${String(i).padStart(6, '0')}`] = r));
    await set(ref(db, `urbanData/${sessionId}`), keyed);
    await runAnalysisForSession(sessionId);
    ids.push(sessionId);
  }
  return ids;
}
