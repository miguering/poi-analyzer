import { defineConfig } from 'vite';

// Rutas relativas: la misma compilación sirve en GitHub Pages, Vercel o Cloudflare.
export default defineConfig({ base: './', build: { target: 'es2022', chunkSizeWarningLimit: 1200 } });
