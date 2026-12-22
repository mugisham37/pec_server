import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    env: {
      DATABASE_URL:
        process.env.DATABASE_URL ?? 'postgres://pec:pec@localhost:5436/pec',
    },
    globals: true,
    root: './',
    include: ['**/*.e2e-spec.ts'],
  },
});
