import { defineConfig } from 'vitest/config';

export default defineConfig({
  server: { port: 5173, strictPort: false },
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
