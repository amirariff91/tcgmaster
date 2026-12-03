import { defineConfig } from 'vitest/config';
import path from 'node:path';

export default defineConfig({
  resolve: {
    alias: {
      '@tcgmaster/shared': path.resolve(import.meta.dirname, 'packages/shared/src/index.ts'),
      '@tcgmaster/workers': path.resolve(import.meta.dirname, 'packages/workers/src/index.ts'),
    },
  },
  test: {
    environment: 'node',
    include: [
      'packages/**/*.test.ts',
      'apps/**/*.test.ts',
    ],
  },
});
