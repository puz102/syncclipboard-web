import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const upstream = process.env.SCW_UPSTREAM || 'http://127.0.0.1:8787';

export default defineConfig({
  plugins: [react()],
  // 相对路径：同一份构建产物可以放在 /、/clip/、任意域名下，不需要重新构建。
  // 需要绝对基路径时用 VITE_BASE=/clip/ npm run build。
  base: process.env.VITE_BASE || './',
  build: {
    outDir: 'dist',
    sourcemap: true,
    target: 'es2022',
    chunkSizeWarningLimit: 900,
  },
  server: {
    port: 5173,
    proxy: {
      '/api': { target: upstream, changeOrigin: true },
      '/file': { target: upstream, changeOrigin: true },
      '/SyncClipboard.json': { target: upstream, changeOrigin: true },
    },
  },
});
