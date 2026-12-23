import { envSchema } from './env.js';

const base = { DATABASE_URL: 'postgres://u:p@localhost:5432/db' };

describe('envSchema', () => {
  it('applies defaults and coerces types', () => {
    const env = envSchema.parse({ ...base, PORT: '5000', SWAGGER_ENABLED: 'false' });
    expect(env).toMatchObject({ PORT: 5000, SWAGGER_ENABLED: false, THROTTLE_LIMIT: 100, NODE_ENV: 'development' });
    expect(env.CORS_ORIGINS).toEqual(['http://localhost:3000', 'http://site.localhost:3000', 'http://admin.localhost:3000']);
  });

  it('splits CORS origins', () => {
    expect(envSchema.parse({ ...base, CORS_ORIGINS: 'https://a.rw, https://b.rw' }).CORS_ORIGINS).toEqual([
      'https://a.rw',
      'https://b.rw',
    ]);
  });

  it('rejects a missing or non-postgres DATABASE_URL', () => {
    expect(envSchema.safeParse({}).success).toBe(false);
    expect(envSchema.safeParse({ DATABASE_URL: 'mysql://x/y' }).success).toBe(false);
  });
});
