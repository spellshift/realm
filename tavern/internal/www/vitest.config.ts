import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: true,
    // Chakra + userEvent tests are CPU-heavy; the 5s default flakes when files run in parallel.
    testTimeout: 20000,
    environment: 'jsdom',
    setupFiles: './src/setupTests.ts',
    coverage: {
      provider: 'v8',
      reporter: ['text', 'lcov'],
      reportsDirectory: './coverage',
    },
  },
});
