import { z } from 'zod';

/** Validated at boot: a missing or malformed variable stops the app before it serves anything. */
export const envSchema = z.object({
  NODE_ENV: z
    .enum(['development', 'test', 'production'])
    .default('development'),
  PORT: z.coerce.number().int().positive().default(4000),
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  DATABASE_POOL_MAX: z.coerce.number().int().positive().default(10),
  CORS_ORIGINS: z
    .string()
    .default('http://localhost:3000')
    .transform((s) =>
      s
        .split(',')
        .map((o) => o.trim())
        .filter(Boolean),
    ),
  THROTTLE_LIMIT: z.coerce.number().int().positive().default(100),
  SWAGGER_ENABLED: z.stringbool().default(true),
});

export type Env = z.infer<typeof envSchema>;
