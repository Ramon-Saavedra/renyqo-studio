import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';
export default defineConfig({
  resolve: {
    alias: {
      '@studio/contracts': fileURLToPath(
        new URL('./packages/contracts/src/index.ts', import.meta.url),
      ),
      '@studio/engine': fileURLToPath(new URL('./packages/engine/src/index.ts', import.meta.url)),
      '@studio/platform-node': fileURLToPath(
        new URL('./packages/platform-node/src/index.ts', import.meta.url),
      ),
    },
  },
  test: {
    include: ['tests/contracts/**/*.test.ts', 'tests/integration/**/*.test.ts'],
    maxWorkers: 1,
  },
});
