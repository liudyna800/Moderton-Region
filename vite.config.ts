import { defineConfig } from 'vite';
import pkg from './package.json' with { type: 'json' };

// GitHub Pages serves the root of `main`, so the built page lives in the repository root.
export default defineConfig({
  plugins: [{ name: 'region-version', transformIndexHtml: { order: 'pre', handler: html => html.replaceAll('%REGION_VERSION%', pkg.version.split('-')[0]) } }],
  root: 'web',
  base: './',
  build: { outDir: '..', emptyOutDir: false, target: 'es2022' },
  worker: { format: 'es' },
  server: { host: true, allowedHosts: true },
});
