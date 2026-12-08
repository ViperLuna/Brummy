import { defineConfig } from 'vite';

// Relative base so the site works from https://<user>.github.io/<repo>/
export default defineConfig({
  base: './',
  build: { outDir: 'dist', sourcemap: false },
  test: { include: ['tests/**/*.test.ts'] },
});
