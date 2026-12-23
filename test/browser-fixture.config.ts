import { defineConfig } from 'vitest/config';

// Seeds the browser-test database (pec_web/e2e). Env (DATABASE_URL, E2E_STATE…) comes from the caller.
export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: { globals: true, root: './', include: ['test/browser-fixture.ts'], testTimeout: 180_000, hookTimeout: 180_000 },
});
