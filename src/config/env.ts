import { z } from 'zod';

/** Development-only fallbacks; production must set every one of these. */
const DEV_SECRETS = {
  SESSION_SECRET: 'dev-only-session-secret-change-me-00000000',
  CSRF_SECRET: 'dev-only-csrf-secret-change-me-000000000000',
  /** Encrypts PII and TOTP secrets at rest. */
  PII_KEY: 'dev-only-pii-key-change-me-0000000000000000',
  /** Signs ticket QR codes; rotating it voids every printed QR. */
  TICKET_QR_SECRET: 'dev-only-ticket-qr-secret-change-me-00000',
  S3_ACCESS_KEY: 'pec',
  S3_SECRET_KEY: 'pecpecpec',
} as const;

const secret = z.string().min(32).optional();

/** Validated at boot: a missing or malformed variable stops the app before it serves anything. */
export const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().positive().default(4000),
    DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
    DATABASE_POOL_MAX: z.coerce.number().int().positive().default(10),
    REDIS_URL: z.url({ protocol: /^rediss?$/ }).default('redis://localhost:6382'),
    S3_ENDPOINT: z.url().default('http://localhost:9020'),
    S3_REGION: z.string().default('us-east-1'),
    S3_BUCKET: z.string().default('pec'),
    S3_ACCESS_KEY: z.string().min(1).optional(),
    S3_SECRET_KEY: z.string().min(1).optional(),
    SESSION_SECRET: secret,
    CSRF_SECRET: secret,
    PII_KEY: secret,
    TICKET_QR_SECRET: secret,
    /** Public origin of pec_web: CORS, CSRF origin checks, links in mail. */
    APP_ORIGIN: z.url().default('http://localhost:3000'),
    /** The public site: ticket, RSVP and survey links point here. */
    SITE_ORIGIN: z.url().default('http://site.localhost:3000'),
    /** Google Wallet service account; without it passes are unsigned. */
    GOOGLE_WALLET_ISSUER_ID: z.string().optional(),
    GOOGLE_WALLET_EMAIL: z.string().optional(),
    GOOGLE_WALLET_PRIVATE_KEY: z.string().optional(),
    // Apple Wallet signing: PEM strings (\n escaped), the pass type id and team id. Unset = unsigned pass.
    APPLE_WALLET_CERT: z.string().optional(),
    APPLE_WALLET_KEY: z.string().optional(),
    APPLE_WALLET_WWDR: z.string().optional(),
    APPLE_WALLET_PASS_TYPE: z.string().optional(),
    APPLE_WALLET_TEAM: z.string().optional(),
    CORS_ORIGINS: z
      .string()
      // The console, public site and platform console are three origins of the same web app.
      .default('http://localhost:3000,http://site.localhost:3000,http://admin.localhost:3000')
      .transform((s) =>
        s
          .split(',')
          .map((o) => o.trim())
          .filter(Boolean),
      ),
    THROTTLE_LIMIT: z.coerce.number().int().positive().default(100),
    /** The worker serves /health here; unset = no server. */
    WORKER_HEALTH_PORT: z.coerce.number().int().positive().optional(),
    /** For PDFs; unset looks for the system Chromium. */
    CHROMIUM_PATH: z.string().optional(),
    TRUST_PROXY: z.string().default('loopback'), // e.g. 'loopback', 'uniquelocal' or hop count behind the load balancer
    SWAGGER_ENABLED: z.stringbool().default(true),
    /** Cloudflare Turnstile on public checkout and the waiting room; unset uses the simulator, which refuses in production. */
    TURNSTILE_SECRET: z.string().optional(),
  })
  .transform((env, ctx) => {
    const secrets = {} as Record<keyof typeof DEV_SECRETS, string>;
    for (const key of Object.keys(DEV_SECRETS) as (keyof typeof DEV_SECRETS)[]) {
      const value = env[key];
      if (!value && env.NODE_ENV === 'production') {
        ctx.addIssue({ code: 'custom', path: [key], message: `${key} is required in production` });
      }
      secrets[key] = value ?? DEV_SECRETS[key];
    }
    return { ...env, ...secrets };
  });

export type Env = z.infer<typeof envSchema>;
