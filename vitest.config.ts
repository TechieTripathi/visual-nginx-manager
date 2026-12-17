import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Use the engine's sources, not its built dist/, so tests run on a fresh clone and never see stale code.
  resolve: { alias: { '@vnm/nginx': fileURLToPath(new URL('./packages/nginx/src/index.ts', import.meta.url)) } },
  test: {
    include: ['packages/*/test/**/*.test.ts', 'apps/api/test/**/*.test.ts'],
    environment: 'node',
  },
});
