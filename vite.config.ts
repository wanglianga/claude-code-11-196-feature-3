import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// 纯静态站点：base 用相对路径，dist/ 可交由任意静态服务器或 nginx 托管。
// 多页入口：主发布台 /、安全表格独立页 /tables/、独立摘页 /excerpt.html。
export default defineConfig({
  base: './',
  plugins: [react()],
  build: {
    target: 'esnext',
    sourcemap: false,
    rollupOptions: {
      input: {
        main: 'index.html',
        tables: 'tables/index.html',
        excerpt: 'excerpt.html',
      },
    },
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
  },
  preview: {
    host: '127.0.0.1',
    port: 4173,
  },
});
