import { createApp } from 'vue';
import App from './App.vue';

async function start() {
  if (__DEMO__) {
    const [{ seedDemo }, { showDemoBanner }] = await Promise.all([
      import('./demo/seed'),
      import('./demo/banner'),
    ]);
    await seedDemo();
    showDemoBanner();
  }
  createApp(App).mount('#app');
}

start();
