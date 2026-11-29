<script setup lang="ts">
import { computed, ref } from 'vue';
import DashboardView from './Dashboard.vue';
import LoggerView from './LoggerView.vue';

type View = 'home' | 'logger' | 'dashboard';

const currentView = ref<View>('home');


const viewTitle = computed(() => {
  switch (currentView.value) {
    case 'logger':
      return 'Logger';
    case 'dashboard':
      return 'Dashboard';
    default:
      return 'Urban Data Logger';
  }
});


function goTo(view: View) {
  currentView.value = view;
}
</script>

<template>
  <div class="app-root">
    <!-- Top bar, only show on logger / dashboard -->
    <header v-if="currentView !== 'home'" class="top-bar">
      <button class="top-bar-back" @click="goTo('home')">
        ← Home
      </button>
      <h1 class="top-bar-title">{{ viewTitle }}</h1>
      <nav class="top-bar-nav">
        <button
          class="pill-nav"
          :class="{ active: currentView === 'logger' }"
          @click="goTo('logger')"
        >
          Logger
        </button>
        <button
          class="pill-nav"
          :class="{ active: currentView === 'dashboard' }"
          @click="goTo('dashboard')"
        >
          Dashboard
        </button>
      </nav>
    </header>

    <main class="app-main">
      <!-- Landing page / hero -------------------------------------------------->
      <section v-if="currentView === 'home'" class="home-wrap">
        <div class="home-hero">
          <div class="home-icon">
            <!-- Simple map-pin glyph -->
            <span>📍</span>
          </div>
          <h1 class="home-title">Urban Data Logger</h1>
          <p class="home-subtitle">
            Advanced sensor logging and analysis platform for urban mobility research.
          </p>
        </div>

        <div class="home-grid">
          <!-- Logger card -->
          <article class="home-card">
            <div class="home-card-icon">
              <span>📈</span>
            </div>
            <h2 class="home-card-title">Logger</h2>
            <p class="home-card-text">
              Real-time sensor data collection with GPS tracking, motion sensors,
              and live weather integration.
            </p>
            <button class="home-card-action" @click="goTo('logger')">
              Start Logging →
            </button>
          </article>

          <!-- Dashboard card -->
          <article class="home-card">
            <div class="home-card-icon">
              <span>📊</span>
            </div>
            <h2 class="home-card-title">Dashboard</h2>
            <p class="home-card-text">
              Comprehensive analysis and visualisation of collected sessions with insights,
              risk scoring, and daily summaries.
            </p>
            <button class="home-card-action" @click="goTo('dashboard')">
              View Analytics →
            </button>
          </article>
        </div>

        <p class="home-footer">
          Powered by Firebase · OpenStreetMap · Open-Meteo
        </p>
      </section>

      <!-- Logger page --------------------------------------------------------->
      <section v-else-if="currentView === 'logger'" class="view-wrap">
        <LoggerView />
      </section>

      <!-- Dashboard page ------------------------------------------------------>
      <section v-else-if="currentView === 'dashboard'" class="view-wrap">
        <DashboardView />
      </section>
    </main>
  </div>
</template>

<style scoped>
/* Page-level background and font */
.app-root {
  min-height: 100vh;
  display: flex;
  flex-direction: column;
  background: #f5f5f7;
  color: #111827;
  font-family: system-ui, -apple-system, BlinkMacSystemFont, "SF Pro Text",
    "SF Pro Display", "Segoe UI", sans-serif;
}

/* Top bar for logger / dashboard views */

.top-bar {
  position: sticky;
  top: 0;
  z-index: 20;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 14px 32px;
  background: rgba(255, 255, 255, 0.9);
  backdrop-filter: blur(18px);
  border-bottom: 1px solid #e5e7eb;
}

.top-bar-title {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
}

.top-bar-back {
  border: none;
  background: transparent;
  font-size: 13px;
  color: #2563eb;
  cursor: pointer;
  padding: 6px 0;
}

.top-bar-nav {
  display: flex;
  gap: 8px;
}

.pill-nav {
  border-radius: 999px;
  border: 1px solid transparent;
  padding: 7px 14px;
  font-size: 11px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  background: transparent;
  color: #4b5563;
  cursor: pointer;
  transition: all 0.15s ease;
}
.pill-nav:hover {
  background: #e5e7eb;
}
.pill-nav.active {
  background: #111827;
  color: #f9fafb;
  border-color: #111827;
}

.app-main {
  flex: 1;
  display: flex;
}

/* Landing page layout */

.home-wrap {
  margin: 0 auto;
  padding: 40px 24px 28px;
  max-width: 960px;
  text-align: center;
}

.home-hero {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
  margin-bottom: 32px;
}

.home-icon {
  width: 56px;
  height: 56px;
  border-radius: 28px;
  background: #e5edff;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 24px;
}

.home-title {
  margin: 0;
  font-size: 32px;
  font-weight: 700;
}
.home-subtitle {
  margin: 0;
  font-size: 14px;
  color: #6b7280;
}

.home-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 18px;
  margin-top: 12px;
}
@media (max-width: 800px) {
  .home-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}

.home-card {
  background: #ffffff;
  border-radius: 24px;
  padding: 20px 18px 18px;
  border: 1px solid #e5e7eb;
  box-shadow: 0 18px 40px rgba(15, 23, 42, 0.06);
  text-align: left;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.home-card-icon {
  width: 40px;
  height: 40px;
  border-radius: 16px;
  background: #eef2ff;
  display: flex;
  align-items: center;
  justify-content: center;
}
.home-card-title {
  margin: 0;
  font-size: 18px;
  font-weight: 600;
}
.home-card-text {
  margin: 0;
  font-size: 13px;
  color: #6b7280;
}
.home-card-action {
  margin-top: 8px;
  align-self: flex-start;
  border-radius: 999px;
  border: none;
  padding: 7px 14px;
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
  background: #111827;
  color: #f9fafb;
  transition: background 0.15s ease, transform 0.1s ease;
}
.home-card-action:hover {
  background: #1f2937;
  transform: translateY(-1px);
}

.home-footer {
  margin-top: 28px;
  font-size: 12px;
  color: #9ca3af;
}

/* Wrapper for Logger / Dashboard views */

.view-wrap {
  flex: 1;
  display: flex;
  justify-content: center;
  padding: 20px 20px 28px;
  overflow: auto;
}
.view-wrap > * {
  width: 100%;
  max-width: 1200px;
}

/* Small tweaks for mobile */

@media (max-width: 600px) {
  .top-bar {
    padding: 10px 14px;
  }
  .top-bar-title {
    font-size: 14px;
  }
}
</style>
