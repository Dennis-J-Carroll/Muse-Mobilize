import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5177,
    // 5178 belongs to Express. Falling through there creates a self-proxy /api loop.
    strictPort: true,
    open: true,
    proxy: {
      // The server binds 127.0.0.1 only, and `localhost` can resolve to ::1 first.
      '/api': { target: 'http://127.0.0.1:5178', changeOrigin: true },
    },
  },
});
