import {fileURLToPath} from 'node:url';
import {defineConfig} from 'vite';
import react from '@vitejs/plugin-react';

// The production build is served from the same origin as qbank-auth, so the
// browser never needs a cross-origin API address. The dev server proxies to
// the production service; the service has no CORS origin configured, so the
// proxy drops the browser Origin header for local development only.
const productionOrigin = 'https://qbank.acharrystar.top:8013';

export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  base: '/',
  plugins: [react()],
  server: {
    port: 4173,
    strictPort: true,
    proxy: {
      '/v1': {target: productionOrigin, changeOrigin: true, secure: true, configure(proxy) {
        proxy.on('proxyReq', request => request.removeHeader('origin'));
      }},
      '/health': {target: productionOrigin, changeOrigin: true, secure: true},
    },
  },
  build: {
    outDir: fileURLToPath(new URL('./dist', import.meta.url)),
    emptyOutDir: true,
    target: 'es2022',
  },
});
