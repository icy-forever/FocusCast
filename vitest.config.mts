import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts', 'src/**/*.test.tsx'],
    environment: 'node',
    // Sets fast-check's global numRuns to PBT_RUNS (100) for every test file.
    setupFiles: ['src/shared/testing/setup.ts'],
  },
});
