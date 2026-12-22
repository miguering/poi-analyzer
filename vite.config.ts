import { defineConfig } from 'vite';

// Relative paths: the same build works on GitHub Pages, Vercel or Cloudflare.
export default defineConfig({ base: './', build: { target: 'es2022', chunkSizeWarningLimit: 1200 } });
