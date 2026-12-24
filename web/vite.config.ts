import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// In dev, the API runs on :3000 and Vite proxies to it, so cookies stay same-origin.
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: { '/api': 'http://localhost:3000', '/mcp': 'http://localhost:3000', '/health': 'http://localhost:3000' },
  },
});
