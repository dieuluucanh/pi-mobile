import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['packages/*/src/**/*.test.ts'],
    setupFiles: ['packages/core/src/test-support/vitest-setup.ts'],
    passWithNoTests: false,
  },
});
