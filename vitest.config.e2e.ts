import { defineConfig } from 'vitest/config';

// Own database and Redis index, so the suite never touches dev data or a running API.
const env = {
  NODE_ENV: 'test',
  DATABASE_URL: 'postgres://pec:pec@localhost:5436/pec_test',
  REDIS_URL: 'redis://localhost:6382/5',
  THROTTLE_LIMIT: '100000',
};

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    env,
    globals: true,
    root: './',
    include: ['**/*.e2e-spec.ts'],
    globalSetup: './test/global-setup.ts',
    setupFiles: ['./test/per-file-db.ts'],
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 120_000,
  },
});
