import { defineConfig } from 'vite';

// GitHub Pages serves the root of `main`, so the built page lives in the repository root.
export default defineConfig({
  root: 'web',
  base: './',
  build: { outDir: '..', emptyOutDir: false, target: 'es2022' },
  worker: { format: 'es' },
  server: { host: true, allowedHosts: true },
});
