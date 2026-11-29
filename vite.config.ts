import vue from '@vitejs/plugin-vue';
import { fileURLToPath } from 'node:url';
import { loadEnv } from 'vite';
import { defineConfig } from 'vitest/config';

// Without a Firebase project configured (or with `--mode demo`), the app is
// built as a self-contained demo: `firebase/app` and `firebase/database` are
// replaced by small in-memory stand-ins and three simulated journeys are
// preloaded. With a `.env.local`, it talks to Firebase as it did originally.
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd());
  const demo = mode === 'demo' || mode === 'test' || !env.VITE_FIREBASE_DATABASE_URL;
  const local = (p: string) => fileURLToPath(new URL(p, import.meta.url));

  return {
    base: process.env.BASE_PATH ?? '/',
    plugins: [vue()],
    define: { __DEMO__: JSON.stringify(demo) },
    resolve: {
      alias: demo
        ? [
            { find: /^firebase\/app$/, replacement: local('./src/demo/firebase-app.ts') },
            { find: /^firebase\/database$/, replacement: local('./src/demo/memory-db.ts') },
          ]
        : [],
    },
    test: {
      environment: 'node',
      include: ['tests/**/*.test.ts'],
    },
  };
});
