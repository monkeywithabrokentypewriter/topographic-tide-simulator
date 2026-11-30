import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const proxyConfig = {
  '/api/esri': {
    target: 'https://server.arcgisonline.com/ArcGIS/rest/services',
    changeOrigin: true,
    rewrite: (path: string) => path.replace(/^\/api\/esri/, ''),
  },
  '/api/terrarium': {
    target: 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium',
    changeOrigin: true,
    rewrite: (path: string) => path.replace(/^\/api\/terrarium/, ''),
  },
  '/api/open-meteo': {
    target: 'https://geocoding-api.open-meteo.com',
    changeOrigin: true,
    rewrite: (path: string) => path.replace(/^\/api\/open-meteo/, ''),
  },
  '/api/nominatim': {
    target: 'https://nominatim.openstreetmap.org',
    changeOrigin: true,
    headers: {
      'User-Agent': 'TopographicTideSimulator/1.0 (https://localhost)',
    },
    rewrite: (path: string) => path.replace(/^\/api\/nominatim/, ''),
  },
};

// https://vite.dev/config/
export default defineConfig({
  base: './',
  plugins: [react()],
  worker: {
    format: 'es',
  },
  server: {
    host: '0.0.0.0',
    port: 5173,
    allowedHosts: true,
    proxy: proxyConfig,
  },
  preview: {
    host: '0.0.0.0',
    port: 5173,
    allowedHosts: true,
    proxy: proxyConfig,
  },
});
