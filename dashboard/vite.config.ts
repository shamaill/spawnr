import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { loadEnv } from 'vite';
import { defineConfig } from 'vitest/config';

const PROJECT_ROOT = fileURLToPath(new URL('..', import.meta.url));

export default defineConfig(({ mode }) => {
  // Only names that start with API_ are read, so no secret can reach the browser.
  const env = loadEnv(mode, PROJECT_ROOT, 'API_');
  const apiPort = env.API_PORT || '4000';

  return {
    plugins: [react(), tailwindcss()],
    server: {
      port: 5173,
      strictPort: true,
      // No other page, for example an app from a PR, may show the dashboard inside itself.
      headers: { 'Content-Security-Policy': "frame-ancestors 'none'" },
      proxy: { '/api': `http://localhost:${apiPort}` },
    },
    test: {
      environment: 'jsdom',
    },
  };
});
