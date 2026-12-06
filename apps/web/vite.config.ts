import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    // In development the API runs on :4000; same-origin /api avoids CORS entirely.
    proxy: { '/api': 'http://localhost:4000' },
  },
  test: { include: ['src/**/*.test.ts'], environment: 'node' },
});
