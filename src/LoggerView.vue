<script setup lang="ts">

import Chart from 'chart.js/auto';
import { ref as dbRef, push, serverTimestamp } from 'firebase/database';
import L, { Circle, Map as LMap, Marker, Polyline } from 'leaflet';
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { runAnalysisForSession } from './analysis';
import { db } from './firebase';

// Helper utilities
const now = () => Date.now();
const toIso = (ms: number) => new Date(ms).toISOString();
const safeNum = (v: number | null | undefined, d = 6) =>
  v == null || Number.isNaN(Number(v)) ? '' : Number(v).toFixed(d);
const sanitize = (s: string) => (s || '').replace(/,/g, ' ');


// Reactive state
const statusText = ref('Idle');
const sensorsEnabled = ref(false);
const motionAllowed = ref(false);
const recording = ref(false);

const userId = ref('');
const mode = ref('');
const env = ref('');
const notes = ref('');

const gpsMs = ref(1000);
const motionMs = ref(500);

const rows = ref<string[]>([]);
const gpsCount = ref(0);
const motionCount = ref(0);
const lastGps = ref<{ lat: number; lon: number } | null>(null);
const lastWeather = ref<{ temp: number | null; wind: number | null } | null>(null);

const totalRows = computed(() => {
  const payloadRows = rows.value.filter(r => !r.startsWith('#'));
  return Math.max(payloadRows.length - 1, 0);
});

const uploadEnabled = ref(true);
let gpsWatchId: number | null = null;
let onMotionHandler: ((e: DeviceMotionEvent) => void) | null = null;
let lastMotionWrite = 0;
let sessionId = '';
let weatherTimer: any = null;

function deviceId(): string {
  const key = 'udl_device_id';
  let id = localStorage.getItem(key);
  if (!id) {
    id = crypto.randomUUID();
    localStorage.setItem(key, id);
  }
  return id;
}

// Map
let map: LMap | null = null;
let posMarker: Marker | null = null;
let accCircle: Circle | null = null;
let trail: Polyline | null = null;
const path: [number, number][] = [];

function initMap() {
  if (map) return;
  map = L.map('live-map');
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    attribution: '© OpenStreetMap contributors'
  }).addTo(map);

  trail = L.polyline([], { color: '#2563eb', weight: 4 }).addTo(map);

  map.setView([53.35, -6.26], 13); // Start centered on Dublin
}

function updateMap(lat: number, lon: number) {
  if (!map) initMap();
  const point: [number, number] = [lat, lon];
  if (!posMarker) {
    posMarker = L.marker(point).addTo(map!);
    accCircle = L.circle(point, { radius: 10, color: '#3b82f6', fillOpacity: 0.25 }).addTo(map!);
  } else {
    posMarker.setLatLng(point);
    accCircle!.setLatLng(point);
  }
  path.push(point);
  trail!.setLatLngs(path);
  map!.setView(point, 16);
}


// Charts (speed / acceleration)

let speedChart: Chart | null = null;
let accChart: Chart | null = null;
const labels: string[] = [];
const speeds: (number | null)[] = [];
const accMagnitudes: (number | null)[] = [];

function initCharts() {
  const ctxSpeed = document.getElementById('speed-chart') as HTMLCanvasElement;
  const ctxAcc = document.getElementById('acc-chart') as HTMLCanvasElement;

  speedChart = new Chart(ctxSpeed, {
    type: 'line',
    data: { labels, datasets: [{ label: 'Speed (m/s)', data: speeds, borderColor: '#2563eb' }] },
    options: { animation: false, scales: { y: { beginAtZero: true } } }
  });

  accChart = new Chart(ctxAcc, {
    type: 'line',
    data: { labels, datasets: [{ label: '|a| (m/s²)', data: accMagnitudes, borderColor: '#f43f5e' }] },
    options: { animation: false, scales: { y: { beginAtZero: true } } }
  });
}

function pushSpeed(t: number, v: number | null) {
  labels.push(new Date(t).toLocaleTimeString());
  speeds.push(v);
  if (labels.length > 200) {
    labels.shift();
    speeds.shift();
    accMagnitudes.shift();
  }
  speedChart?.update();
}

function pushAcc(t: number, ax: number | null, ay: number | null, az: number | null) {
  const m = ax && ay && az ? Math.sqrt(ax * ax + ay * ay + az * az) : null;
  accMagnitudes.push(m);
  accChart?.update();
}


// Firebase upload
function appendRow(o: Record<string, string | number>) {
  const payload = { ...o, ts_server: serverTimestamp() };

  if (uploadEnabled.value && sessionId) {
    push(dbRef(db, `urbanData/${sessionId}`), payload).catch(err =>
      console.error('Upload error:', err)
    );
  }

  rows.value.push(Object.values(o).join(','));
}

// Weather Fetch (Open-Meteo)
async function fetchWeatherOnce() {
  try {
    const coords = lastGps.value ?? { lat: 53.35, lon: -6.26 };
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${coords.lat}&longitude=${coords.lon}&current=temperature_2m,wind_speed_10m`;

    const res = await fetch(url);
    const data = await res.json();

    const c = data.current;
    if (!c) return;

    lastWeather.value = {
      temp: c.temperature_2m ?? null,
      wind: c.wind_speed_10m ?? null
    };

    if (uploadEnabled.value) {
      push(dbRef(db, 'openData/weather'), {
        ts: now(),
        lat: coords.lat,
        lon: coords.lon,
        temp_c: c.temperature_2m,
        wind_mps: c.wind_speed_10m,
        source: 'open-meteo'
      });
    }
  } catch (e) {
    console.error('Weather error:', e);
  }
}


// Buttons
async function enableSensors() {
  // Ask device for motion permission (iOS)
  try {
    if ((DeviceMotionEvent as any).requestPermission) {
      const res = await (DeviceMotionEvent as any).requestPermission();
      motionAllowed.value = res === 'granted';
    } else {
      motionAllowed.value = true;
    }
  } catch {
    motionAllowed.value = false;
  }

  sensorsEnabled.value = true;
  statusText.value = 'Sensors enabled — ready to start.';
}

function startLogging() {
  if (!sensorsEnabled.value) return;

  sessionId = `sess-${now()}`;
  recording.value = true;

  rows.value = [];
  gpsCount.value = 0;
  motionCount.value = 0;
  lastMotionWrite = 0;

  statusText.value = 'Recording…';

  // GPS
  gpsWatchId = navigator.geolocation.watchPosition(
    pos => {
      const c = pos.coords;
      const t = now();

      const lat = Number(c.latitude);
      const lon = Number(c.longitude);

      lastGps.value = { lat, lon };
      updateMap(lat, lon);
      pushSpeed(t, c.speed ?? null);

      appendRow({
        type: 'gps',
        ts: t,
        ts_iso: toIso(t),
        device_id: deviceId(),
        user_id: userId.value,
        session_id: sessionId,
        mode_label: mode.value,
        environment: env.value,
        notes: notes.value,
        lat,
        lon,
        accuracy_m: c.accuracy ?? '',
        speed_mps: c.speed ?? '',
        heading_deg: c.heading ?? '',
        ax: '',
        ay: '',
        az: ''
      });

      gpsCount.value++;
    },
    err => (statusText.value = 'GPS error: ' + err.message),
    { enableHighAccuracy: true }
  );

  // Motion
  if (motionAllowed.value) {
    onMotionHandler = (ev: DeviceMotionEvent) => {
      if (!recording.value) return;
      const t = now();
      if (t - lastMotionWrite < motionMs.value) return;
      lastMotionWrite = t;

      const ax = ev.acceleration?.x ?? null;
      const ay = ev.acceleration?.y ?? null;
      const az = ev.acceleration?.z ?? null;

      pushAcc(t, ax, ay, az);

      appendRow({
        type: 'motion',
        ts: t,
        ts_iso: toIso(t),
        device_id: deviceId(),
        user_id: userId.value,
        session_id: sessionId,
        mode_label: mode.value,
        environment: env.value,
        notes: notes.value,
        lat: '',
        lon: '',
        accuracy_m: '',
        speed_mps: '',
        heading_deg: '',
        ax: safeNum(ax),
        ay: safeNum(ay),
        az: safeNum(az)
      });

      motionCount.value++;
    };

    window.addEventListener('devicemotion', onMotionHandler, { passive: true });
  }

  // Weather every 2 minutes
  weatherTimer = setInterval(fetchWeatherOnce, 120000);
  fetchWeatherOnce();
}

function stopLogging() {
  recording.value = false;

  if (gpsWatchId) {
    navigator.geolocation.clearWatch(gpsWatchId);
    gpsWatchId = null;
  }

  if (onMotionHandler) {
    window.removeEventListener('devicemotion', onMotionHandler);
    onMotionHandler = null;
  }

  if (weatherTimer) clearInterval(weatherTimer);

  statusText.value = 'Stopped';
}

async function runAnalysis() {
  if (!sessionId) {
    statusText.value = 'No session to analyse.';
    return;
  }

  statusText.value = 'Running analysis…';

  try {
    const res = await runAnalysisForSession(sessionId);

    if (!res) {
      statusText.value = 'Analysis failed: no data available for this session.';
      return;
    }

    statusText.value =
      `Analysis: ${res.total_distance_km.toFixed(2)} km, ` +
      `avg speed ${res.avg_speed_kmh.toFixed(1)} km/h, ` +
      `risk ${res.risk_score.toFixed(2)}`;
  } catch (e: any) {
    statusText.value = 'Analysis error: ' + (e?.message || e);
  }
}

//Lifecycle

onMounted(() => {
  initMap();
  initCharts();
  statusText.value = 'Idle';
});

onBeforeUnmount(() => {
  stopLogging();
});
</script>


<template>
  <div class="logger-root">
    <div class="logger-header">
      <h2>Logger</h2>
      <p class="status">{{ statusText }}</p>
    </div>

    <div class="logger-grid">

      <div class="card left-col">

        <h3>Session Info</h3>

        <label>
          User ID
          <input v-model="userId" placeholder="Optional" />
        </label>

        <label>
          Mode
          <input v-model="mode" placeholder="e.g., driving, walking" />
        </label>

        <label>
          Environment
          <input v-model="env" placeholder="e.g., urban, highway" />
        </label>

        <label>
          Notes
          <textarea v-model="notes" placeholder="Optional notes" />
        </label>

        <h3>Sampling</h3>

        <label>
          GPS interval (ms)
          <input type="number" v-model.number="gpsMs" />
        </label>

        <label>
          Motion interval (ms)
          <input type="number" v-model.number="motionMs" />
        </label>

        <h3>Controls</h3>

        <button class="btn" @click="enableSensors">Enable Sensors</button>
        <button class="btn primary" @click="startLogging" :disabled="!sensorsEnabled">Start</button>
        <button class="btn danger" @click="stopLogging" :disabled="!recording">Stop</button>

        <button class="btn" @click="runAnalysis" :disabled="!sessionId">Run Analysis</button>

        <label class="cloud-toggle">
          <input type="checkbox" v-model="uploadEnabled" />
          Cloud Upload: {{ uploadEnabled ? 'On' : 'Off' }}
        </label>
      </div>

      <div class="right-col">

        <div class="card">
          <h3>Live GPS Tracking</h3>
          <div id="live-map" class="map"></div>
        </div>

        <div class="chart-grid">
          <div class="card">
            <h3>Speed</h3>
            <canvas id="speed-chart"></canvas>
          </div>

          <div class="card">
            <h3>Acceleration</h3>
            <canvas id="acc-chart"></canvas>
          </div>
        </div>

        <div class="card stats">
          <h3>Sampling Stats</h3>
          <p><strong>GPS samples:</strong> {{ gpsCount }}</p>
          <p><strong>Motion samples:</strong> {{ motionCount }}</p>
          <p><strong>Total rows:</strong> {{ totalRows }}</p>
        </div>

      </div>
    </div>
  </div>
</template>


<style scoped>
.logger-root {
  width: 100%;
  display: flex;
  flex-direction: column;
  gap: 18px;
}

.logger-header {
  margin-top: 4px;
}
.logger-header h2 {
  font-size: 26px;
  margin: 0;
}
.status {
  font-size: 13px;
  color: #6b7280;
  margin-top: 2px;
}

.logger-grid {
  display: grid;
  grid-template-columns: 320px 1fr;
  gap: 20px;
}
@media (max-width: 920px) {
  .logger-grid {
    grid-template-columns: 1fr;
  }
}

.card {
  padding: 18px 20px;
  border-radius: 20px;
  background: #ffffff;
  border: 1px solid #e5e7eb;
  box-shadow: 0 4px 18px rgba(0,0,0,0.05);
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.left-col label,
.left-col textarea,
.left-col input {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

input, textarea {
  border: 1px solid #d1d5db;
  border-radius: 10px;
  padding: 8px;
  font-size: 14px;
}

.btn {
  border-radius: 12px;
  padding: 10px 14px;
  border: none;
  background: #e5e7eb;
  cursor: pointer;
}
.btn:hover {
  background: #d1d5db;
}
.btn.primary {
  background: #2563eb;
  color: white;
}
.btn.primary:hover {
  background: #1d4ed8;
}
.btn.danger {
  background: #ef4444;
  color: white;
}
.btn.danger:hover {
  background: #dc2626;
}

.cloud-toggle {
  font-size: 14px;
}

.map {
  width: 100%;
  height: 260px;
  border-radius: 14px;
  overflow: hidden;
}

.chart-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 20px;
}

.stats p {
  margin: 0;
  font-size: 14px;
}
</style>
