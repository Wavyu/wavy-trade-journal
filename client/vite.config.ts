import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const viteHost = process.env.WTJ_VITE_HOST || undefined;
const vitePort = Number(process.env.WTJ_VITE_PORT) || 5173;
const apiTarget = process.env.WTJ_API_TARGET || 'http://localhost:3001';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    ...(viteHost ? { host: viteHost } : {}),
    port: vitePort,
    strictPort: Boolean(process.env.WTJ_VITE_PORT),
    proxy: {
      '/api': {
        target: apiTarget,
        changeOrigin: true,
      },
      '/uploads': {
        target: apiTarget,
        changeOrigin: true,
      },
    },
  },
});
