import { defineConfig } from 'vitest/config';
// @ts-expect-error -- plain JavaScript, which comes without type descriptions
import { worldVersion } from './tools/world-version.mjs';

export default defineConfig({
  define: { __WORLD_VERSION__: JSON.stringify(worldVersion()) },
  // Relative addresses, so the built game also works from a sub-address such as
  // https://<name>.github.io/Titan-world/ (GitHub Pages). The game finds its own files
  // relative to the page too (document.baseURI).
  base: './',
  server: { port: 5173, strictPort: false },
  // The same address as during development, because browsers keep settings per address.
  preview: { port: 5173, strictPort: false },
  worker: { format: 'es' },
  build: {
    target: 'es2022',
    // Rapier ships its physics engine embedded in one file, so a large chunk is expected.
    chunkSizeWarningLimit: 5500,
  },
  test: {
    include: ['tests/unit/**/*.test.ts'],
    environment: 'node',
    // Some tests build a whole town or simulate minutes of walking. On a small fanless
    // computer that is hot or busy they take up to ~15 s, so the 5 s default fails them
    // although their results are right. The tests check behaviour, not speed.
    testTimeout: 60_000,
  },
});
