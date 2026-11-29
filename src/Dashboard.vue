<script setup lang="ts">
/**
 * Reads summarised analysis results from Firebase and
 * presents them in a clean analytics dashboard:
 *  - Session list (from /sessions_index)
 *  - Per-session analysis (from /analysis/{sessionId})
 *  - Daily summary (from /daily_summaries/{YYYY-MM-DD})
 *  - Route risk map, metrics cards, charts, insight text, recommendations, events
 */

import Chart from 'chart.js/auto';
import { ref as dbRef, get } from 'firebase/database';
import L, { Map as LMap, Polyline } from 'leaflet';
import { computed, nextTick, onMounted, ref, watch } from 'vue';
import { db } from './firebase';

interface SessionIndexEntry {
  start_ts: number;
  risk_score: number;
  total_distance_km: number;
  data_quality_flag?: 'low' | 'medium' | 'high';
}

interface SegmentAnalysis {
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

interface DrivingEvent {
  ts: number;
  type: 'harsh_brake' | 'overspeed' | 'sudden_slowdown';
  description: string;
  speed_kmh?: number | null;
}

interface AnalysisResult {
  total_distance_km: number;
  avg_speed_kmh: number;
  max_speed_kmh: number;
  hard_brakes: number;
  mean_temp_c: number | null;
  mean_wind_mps: number | null;
  risk_score: number;

  stopped_seconds: number;
  slow_seconds: number;
  moving_seconds: number;

  high_risk_distance_km: number;
  high_risk_time_s: number;
  medium_risk_distance_km: number;
  medium_risk_time_s: number;

  avg_jerk: number | null;
  max_jerk: number | null;
  speed_stddev: number | null;
  driving_style_score: number;

  corr_wind_vs_speed: number | null;
  corr_temp_vs_speed_var: number | null;

  events: DrivingEvent[];

  insight_summary: string;
  recommendations: string[];
  data_quality_flag: 'low' | 'medium' | 'high';

  metadata?: {
    mode_label: string | null;
    environment: string | null;
  };

  segments: SegmentAnalysis[];
  computed_at: string;
  analysis_version: string;
}

interface DailySummary {
  sessions: number;
  total_distance_km: number;
  avg_risk_score: number;
}

const formatTime = (ts: number) =>
  new Date(ts).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit'
  });

const formatDate = (ts: number) =>
  new Date(ts).toLocaleDateString([], {
    year: 'numeric',
    month: 'short',
    day: 'numeric'
  });


// Reactive state

const sessionsIndex = ref<Record<string, SessionIndexEntry>>({});
const sessionIds = ref<string[]>([]);

const selectedSessionId = ref<string>('');
const analysis = ref<AnalysisResult | null>(null);

const dailySummary = ref<DailySummary | null>(null);

const loading = ref(false);
const errorMsg = ref<string | null>(null);

let map: LMap | null = null;
let routeLayer: L.FeatureGroup<any> | null = null;
let speedChart: Chart | null = null;
let timeChart: Chart | null = null;

// Derived values
const currentSession = computed(() => {
  if (!selectedSessionId.value) return null;
  return sessionsIndex.value[selectedSessionId.value] ?? null;
});

const currentDayKey = computed(() => {
  if (!analysis.value || !analysis.value.segments.length) return null;
  const firstSeg = analysis.value.segments[0];
  return new Date(firstSeg.ts_start).toISOString().slice(0, 10); // YYYY-MM-DD
});

const timeBreakdownPercent = computed(() => {
  if (!analysis.value) return { stopped: 0, slow: 0, moving: 0 };
  const a = analysis.value;
  const total = a.stopped_seconds + a.slow_seconds + a.moving_seconds;
  if (total <= 0) return { stopped: 0, slow: 0, moving: 0 };
  return {
    stopped: (a.stopped_seconds / total) * 100,
    slow: (a.slow_seconds / total) * 100,
    moving: (a.moving_seconds / total) * 100
  };
});


// Data loading from Firebase
async function loadSessionsIndex() {
  try {
    const snap = await get(dbRef(db, 'sessions_index'));
    if (!snap.exists()) {
      sessionsIndex.value = {};
      sessionIds.value = [];
      return;
    }

    const data = snap.val() as Record<string, SessionIndexEntry>;
    sessionsIndex.value = data;

    // newest session first
    sessionIds.value = Object.keys(data).sort(
      (a, b) => (data[b].start_ts ?? 0) - (data[a].start_ts ?? 0)
    );

    // auto-select latest session if none chosen yet
    if (sessionIds.value.length && !selectedSessionId.value) {
      selectedSessionId.value = sessionIds.value[0];
    }
  } catch (e) {
    console.error('Failed to load sessions_index', e);
    errorMsg.value = 'Failed to load sessions index.';
  }
}

async function loadAnalysis(sessionId: string) {
  if (!sessionId) {
    analysis.value = null;
    dailySummary.value = null;
    return;
  }

  loading.value = true;
  errorMsg.value = null;

  try {
    const snap = await get(dbRef(db, `analysis/${sessionId}`));
    if (!snap.exists()) {
      analysis.value = null;
      dailySummary.value = null;
      errorMsg.value =
        'No analysis found for this session (run analysis on the Logger tab first).';
      loading.value = false;
      return;
    }

    const raw = snap.val() as any;

    // Making sure segments and events are safe arrays to avoid runtime crashes
    const safeSegments: SegmentAnalysis[] = Array.isArray(raw.segments)
      ? raw.segments
      : [];
    const safeEvents: DrivingEvent[] = Array.isArray(raw.events)
      ? raw.events
      : [];

    analysis.value = {
      ...raw,
      segments: safeSegments,
      events: safeEvents
    } as AnalysisResult;

    if (currentDayKey.value) {
      const dailySnap = await get(
        dbRef(db, `daily_summaries/${currentDayKey.value}`)
      );
      dailySummary.value = dailySnap.exists()
        ? (dailySnap.val() as DailySummary)
        : null;
    } else {
      dailySummary.value = null;
    }

    // The map and chart containers only exist once loading has finished,
    // so render after Vue has updated the DOM.
    loading.value = false;
    await nextTick();
    renderMap();
    renderSpeedChart();
    renderTimeChart();
  } catch (e) {
    console.error('Failed to load analysis', e);
    errorMsg.value = 'Failed to load analysis.';
  } finally {
    loading.value = false;
  }
}


// Map (Leaflet)
function renderMap() {
  if (!analysis.value || !analysis.value.segments.length) return;

  const segments = analysis.value.segments;

  // The container is recreated whenever a new session loads.
  const container = document.getElementById('dash-map');
  if (map && map.getContainer() !== container) {
    map.remove();
    map = null;
    routeLayer = null;
  }

  if (!map) {
    map = L.map('dash-map', { zoomControl: true });
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '© OpenStreetMap contributors'
    }).addTo(map);
  }

  if (routeLayer) {
    routeLayer.remove();
    routeLayer = null;
  }

  const polylines: Polyline[] = [];

  segments.forEach(seg => {
    const start: [number, number] = [seg.lat_start, seg.lon_start];
    const end: [number, number] = [seg.lat_end, seg.lon_end];

    let color = '#22c55e'; // low
    if (seg.risk_level === 'medium') color = '#eab308';
    if (seg.risk_level === 'high') color = '#ef4444';

    const line = L.polyline([start, end], {
      color,
      weight: 4,
      opacity: 0.9
    }).addTo(map!);

    polylines.push(line);
  });

  routeLayer = L.featureGroup(polylines);
  routeLayer!.addTo(map!);
  map!.fitBounds(routeLayer!.getBounds(), { padding: [24, 24] });
}

// Charts (Chart.js)
function renderSpeedChart() {
  if (!analysis.value || !analysis.value.segments.length) return;

  const labels: string[] = [];
  const speeds: number[] = [];

  analysis.value.segments.forEach(seg => {
    const mid = seg.ts_start + (seg.ts_end - seg.ts_start) / 2;
    labels.push(formatTime(mid));
    speeds.push(seg.avg_speed_kmh);
  });

  const ctx = document.getElementById('dash-speed-chart') as HTMLCanvasElement | null;
  if (!ctx) return;

  if (speedChart) speedChart.destroy();

  speedChart = new Chart(ctx, {
    type: 'line',
    data: {
      labels,
      datasets: [
        {
          label: 'Speed (km/h)',
          data: speeds,
          borderColor: '#2563eb',
          borderWidth: 2,
          tension: 0.25,
          pointRadius: 0
        }
      ]
    },
    options: {
      responsive: true,
      animation: false,
      plugins: {
        legend: { display: false }
      },
      scales: {
        x: { ticks: { maxTicksLimit: 6 } },
        y: { beginAtZero: true }
      }
    }
  });
}

// Doughnut chart for time spent stopped / slow / moving
function renderTimeChart() {
  if (!analysis.value) return;
  const a = analysis.value;
  const total = a.stopped_seconds + a.slow_seconds + a.moving_seconds;
  if (total <= 0) return;

  const ctx = document.getElementById('dash-time-chart') as HTMLCanvasElement | null;
  if (!ctx) return;

  if (timeChart) timeChart.destroy();

  timeChart = new Chart(ctx, {
    type: 'doughnut',
    data: {
      labels: ['Stopped', 'Slow', 'Moving'],
      datasets: [
        {
          data: [a.stopped_seconds, a.slow_seconds, a.moving_seconds],
          backgroundColor: ['#9ca3af', '#eab308', '#22c55e'],
          borderWidth: 0
        }
      ]
    },
    options: {
      responsive: true,
      animation: false,
      plugins: {
        legend: { position: 'bottom', labels: { usePointStyle: true, boxWidth: 8 } }
      },
      cutout: '60%'
    }
  });
}

onMounted(async () => {
  await loadSessionsIndex();
  if (selectedSessionId.value) {
    await loadAnalysis(selectedSessionId.value);
  }
});

watch(selectedSessionId, async id => {
  if (id) {
    await loadAnalysis(id);
  } else {
    analysis.value = null;
    dailySummary.value = null;
  }
});
</script>

<template>
  <div class="dash-shell">
    <aside class="dash-sidebar">
      <div class="sidebar-header">
        <h2>Sessions</h2>
        <p>Select a logged session to inspect its analysis.</p>
      </div>

      <div class="sidebar-list">
        <button
          v-for="id in sessionIds"
          :key="id"
          class="session-item"
          :class="{ active: id === selectedSessionId }"
          @click="selectedSessionId = id"
        >
          <div class="session-line">
            <span class="session-id">{{ id }}</span>
            <span
              class="session-pill"
              :data-quality="sessionsIndex[id]?.data_quality_flag ?? 'n/a'"
            >
              {{ sessionsIndex[id]?.data_quality_flag ?? 'n/a' }}
            </span>
          </div>
          <div class="session-meta">
            <span>{{ (sessionsIndex[id]?.total_distance_km ?? 0).toFixed(2) }} km</span>
            <span>risk {{ (sessionsIndex[id]?.risk_score ?? 0).toFixed(2) }}</span>
          </div>
        </button>

        <p v-if="!sessionIds.length" class="sidebar-empty">
          No sessions have analysis yet. Record a session in the Logger and click “Run Analysis”.
        </p>
      </div>

      <div v-if="dailySummary && currentDayKey" class="sidebar-daily">
        <h3>Day overview</h3>
        <p class="day-label">{{ currentDayKey }}</p>
        <p class="day-metric">
          {{ dailySummary.sessions }} session{{ dailySummary.sessions === 1 ? '' : 's' }}
        </p>
        <p class="day-metric">
          {{ dailySummary.total_distance_km.toFixed(2) }} km total
        </p>
        <p class="day-sub">
          Avg risk {{ dailySummary.avg_risk_score.toFixed(2) }}
        </p>
      </div>
    </aside>

    <!-- Main analysis area -->
    <section class="dash-main">
      <section class="card dash-header" v-if="analysis">
        <div class="dash-header-main">
          <h1>Session overview</h1>
          <p class="dash-header-sub">
            {{ analysis.metadata?.mode_label || 'unknown mode' }}
            •
            {{ analysis.metadata?.environment || 'environment not set' }}
            •
            analysed {{ new Date(analysis.computed_at).toLocaleString() }}
          </p>
        </div>
        <div class="dash-header-meta">
          <div class="chip">
            <span class="chip-label">Quality</span>
            <span class="chip-value">{{ analysis.data_quality_flag }}</span>
          </div>
          <div class="chip">
            <span class="chip-label">Style</span>
            <span class="chip-value">{{ analysis.driving_style_score.toFixed(0) }}/100</span>
          </div>
        </div>
      </section>

      <section class="card" v-if="loading">
        <p>Loading analysis…</p>
      </section>

      <section class="card" v-if="errorMsg && !loading">
        <p>{{ errorMsg }}</p>
      </section>

      <!-- Quick stats row -->
      <section v-if="analysis && !loading" class="stats-grid">
        <div class="card stat-card">
          <h3>Distance</h3>
          <p class="stat-primary">{{ analysis.total_distance_km.toFixed(2) }} km</p>
          <p class="stat-sub">Total distance travelled</p>
        </div>
        <div class="card stat-card">
          <h3>Speed</h3>
          <p class="stat-primary">
            {{ analysis.avg_speed_kmh.toFixed(1) }} km/h
            <span class="stat-secondary">
              max {{ analysis.max_speed_kmh.toFixed(1) }}
            </span>
          </p>
          <p class="stat-sub">Average and peak speed</p>
        </div>
        <div class="card stat-card">
          <h3>Risk</h3>
          <p class="stat-primary">
            {{ analysis.risk_score.toFixed(2) }}
          </p>
          <p class="stat-sub">
            High-risk distance {{ analysis.high_risk_distance_km.toFixed(2) }} km
          </p>
        </div>
        <div class="card stat-card">
          <h3>Weather</h3>
          <p class="stat-primary">
            <span v-if="analysis.mean_temp_c != null">
              {{ analysis.mean_temp_c.toFixed(1) }}°C
            </span>
            <span v-else>n/a</span>
          </p>
          <p class="stat-sub">
            Wind
            {{ analysis.mean_wind_mps != null ? analysis.mean_wind_mps.toFixed(1) + ' m/s' : 'n/a' }}
          </p>
        </div>
      </section>

      <!-- Map + insights -->
      <section v-if="analysis && !loading" class="card split-layout">
        <div class="split-left">
          <h3 class="section-label">Route risk map</h3>
          <div id="dash-map" class="map-frame"></div>
          <p class="section-footnote">
            Segments are coloured by risk: green (low), amber (medium), red (high).
          </p>
        </div>
        <div class="split-right">
          <h3 class="section-label">Insight summary</h3>
          <p class="insight-text">
            {{ analysis.insight_summary }}
          </p>
          <h3 class="section-label" style="margin-top:18px;">Recommendations</h3>
          <ul class="recs">
            <li v-for="(rec, idx) in analysis.recommendations" :key="idx">
              {{ rec }}
            </li>
          </ul>
        </div>
      </section>

      <!-- Charts -->
      <section v-if="analysis && !loading" class="card split-layout">
        <div class="split-left">
          <h3 class="section-label">Speed over time</h3>
          <canvas id="dash-speed-chart" height="190"></canvas>
        </div>
        <div class="split-right">
          <h3 class="section-label">Time spent in each state</h3>
          <canvas id="dash-time-chart" height="190"></canvas>
          <p class="section-footnote">
            Stopped {{ timeBreakdownPercent.stopped.toFixed(0) }}% •
            Slow {{ timeBreakdownPercent.slow.toFixed(0) }}% •
            Moving {{ timeBreakdownPercent.moving.toFixed(0) }}%
          </p>
        </div>
      </section>

      <!-- Events -->
      <section v-if="analysis && !loading" class="card">
        <h3 class="section-label">Detected events</h3>
        <p v-if="!analysis.events.length" class="empty-text">
          No notable events detected for this session.
        </p>
        <ul v-else class="events-list">
          <li v-for="(ev, idx) in analysis.events.slice(0, 8)" :key="idx">
            <div class="event-line">
              <span class="event-type">{{ ev.type }}</span>
              <span class="event-time">{{ formatTime(ev.ts) }}</span>
            </div>
            <div class="event-desc">
              {{ ev.description }}
              <span v-if="ev.speed_kmh != null">
                (speed {{ ev.speed_kmh.toFixed(1) }} km/h)
              </span>
            </div>
          </li>
        </ul>
      </section>

      <section v-if="!analysis && !loading && !errorMsg" class="card">
        <p>
          Select a session on the left to load analysis. Make sure you have run analysis for at least one session from the Logger tab.
        </p>
      </section>
    </section>
  </div>
</template>

<style scoped>
.dash-shell {
  display: grid;
  grid-template-columns: 280px minmax(0, 1fr);
  gap: 16px;
}

.dash-sidebar {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.sidebar-header h2 {
  margin: 0 0 4px;
  font-size: 16px;
  font-weight: 600;
}
.sidebar-header p {
  margin: 0;
  font-size: 12px;
  color: #6b7280;
}

.sidebar-list {
  border-radius: 16px;
  background: #ffffff;
  border: 1px solid #e5e7eb;
  padding: 8px;
  max-height: 380px;
  overflow-y: auto;
}
.session-item {
  width: 100%;
  text-align: left;
  border: none;
  background: transparent;
  border-radius: 12px;
  padding: 8px 10px;
  margin-bottom: 4px;
  cursor: pointer;
  transition: background 0.15s ease, box-shadow 0.15s ease;
}
.session-item:hover {
  background: #f3f4f6;
}
.session-item.active {
  background: #111827;
  box-shadow: 0 8px 20px rgba(15,23,42,0.26);
}
.session-item.active .session-id,
.session-item.active .session-meta span {
  color: #f9fafb;
}

.session-line {
  display:flex;
  justify-content:space-between;
  align-items:center;
}
.session-id {
  font-size: 11px;
  font-weight: 600;
  color:#111827;
  letter-spacing:0.04em;
  text-transform:uppercase;
}
.session-meta {
  display:flex;
  gap:10px;
  margin-top:2px;
  font-size:11px;
  color:#4b5563;
}

.session-pill {
  font-size:10px;
  text-transform:uppercase;
  letter-spacing:0.12em;
  padding:3px 7px;
  border-radius:999px;
  border:1px solid #d1d5db;
  color:#111827;
}
.session-pill[data-quality="low"] {
  border-color:#f97316;
  color:#9a3412;
}
.session-pill[data-quality="medium"] {
  border-color:#eab308;
  color:#854d0e;
}
.session-pill[data-quality="high"] {
  border-color:#22c55e;
  color:#14532d;
}

.sidebar-empty {
  font-size: 12px;
  color: #6b7280;
  margin: 8px 0 0;
}

.sidebar-daily {
  border-radius: 16px;
  background: #ffffff;
  border: 1px solid #e5e7eb;
  padding: 12px 14px;
}
.sidebar-daily h3 {
  margin:0 0 4px;
  font-size: 13px;
  font-weight: 500;
}
.day-label {
  margin:0 0 8px;
  font-size:11px;
  text-transform:uppercase;
  letter-spacing:0.12em;
  color:#6b7280;
}
.day-metric {
  margin:0;
  font-size:13px;
  color:#111827;
}
.day-metric + .day-metric {
  margin-top:2px;
}
.day-sub {
  margin:8px 0 0;
  font-size:11px;
  color:#6b7280;
}

/* Main content */

.dash-main {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.card {
  background:#ffffff;
  border-radius: 18px;
  padding: 16px 18px;
  border:1px solid #e5e7eb;
  box-shadow: 0 12px 24px rgba(15,23,42,0.06);
}

.dash-header {
  display:flex;
  justify-content:space-between;
  align-items:flex-start;
  gap:16px;
}

.dash-header-main h1 {
  margin:0 0 4px;
  font-size:20px;
  font-weight:600;
}
.dash-header-sub {
  margin:0;
  font-size:12px;
  color:#6b7280;
}

.dash-header-meta {
  display:flex;
  gap:8px;
}
.chip {
  border-radius:999px;
  padding:6px 10px;
  background:#111827;
  color:#f9fafb;
  display:flex;
  flex-direction:column;
  align-items:flex-start;
}
.chip-label {
  font-size:9px;
  text-transform:uppercase;
  letter-spacing:0.12em;
  color:#9ca3af;
}
.chip-value {
  font-size:12px;
  font-weight:500;
}

.stats-grid {
  display:grid;
  grid-template-columns: repeat(4, minmax(0,1fr));
  gap:12px;
}
.stat-card h3 {
  margin:0 0 6px;
  font-size:13px;
  font-weight:500;
  color:#0f172a;
}
.stat-primary {
  margin:0;
  font-size:18px;
  font-weight:600;
  color:#020617;
}
.stat-secondary {
  font-size:11px;
  font-weight:400;
  margin-left:6px;
  color:#6b7280;
}
.stat-sub {
  margin:4px 0 0;
  font-size:11px;
  color:#6b7280;
}

.split-layout {
  display:grid;
  grid-template-columns: minmax(0,1.3fr) minmax(0,1fr);
  gap:16px;
}
.split-left, .split-right {
  display:flex;
  flex-direction:column;
}

.section-label {
  font-size:12px;
  text-transform:uppercase;
  letter-spacing:0.12em;
  color:#6b7280;
  margin:0 0 8px;
}
.map-frame {
  width:100%;
  height: 260px;
  border-radius: 14px;
  overflow: hidden;
  background:#e5e7eb;
}
.section-footnote {
  margin:6px 0 0;
  font-size:11px;
  color:#6b7280;
}

.insight-text {
  font-size:13px;
  color:#111827;
  line-height:1.5;
}
.recs {
  padding-left:16px;
  margin:4px 0 0;
  font-size:13px;
  color:#111827;
}
.recs li + li {
  margin-top:4px;
}

.events-list {
  list-style:none;
  padding:0;
  margin:0;
  font-size:13px;
}
.event-line {
  display:flex;
  justify-content:space-between;
  color:#111827;
}
.event-type {
  font-weight:500;
}
.event-time {
  font-size:11px;
  color:#6b7280;
}
.event-desc {
  font-size:12px;
  color:#4b5563;
}
.events-list li + li {
  margin-top:8px;
}
.empty-text {
  font-size:13px;
  color:#6b7280;
}

/* Responsive tweaks */

@media (max-width: 900px) {
  .dash-shell {
    grid-template-columns: minmax(0,1fr);
  }
  .dash-sidebar {
    order:2;
  }
  .dash-main {
    order:1;
  }
  .stats-grid {
    grid-template-columns: repeat(2, minmax(0,1fr));
  }
  .split-layout {
    grid-template-columns: minmax(0,1fr);
  }
}
</style>
