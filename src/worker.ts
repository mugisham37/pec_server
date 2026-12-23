import { createServer } from 'node:http';
import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { getDrizzleToken } from '@nestjs/drizzle';
import { sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import type { Env } from './config/env.js';
import type { Database } from './database/database.module.js';
import { REDIS } from './shared/redis.module.js';
import { NestFactory } from '@nestjs/core';
import { createLogger } from './shared/request-context.js';
import { WorkerModule } from './worker.module.js';

// The open Redis connection keeps this process alive until SIGTERM.
const app = await NestFactory.createApplicationContext(WorkerModule, { logger: createLogger() });
app.enableShutdownHooks();
new Logger('Worker').log('Worker started');

const port = app.get<ConfigService<Env, true>>(ConfigService).get('WORKER_HEALTH_PORT', { infer: true });
if (port) {
  const db = app.get<Database>(getDrizzleToken(), { strict: false });
  const redis = app.get<Redis>(REDIS, { strict: false });
  const health = createServer((req, res) => {
    if (req.url !== '/health') return void res.writeHead(404).end();
    void Promise.all([redis.ping(), db.execute(sql`select 1`)]).then(
      () => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ status: 'ok', uptimeSeconds: Math.round(process.uptime()) })),
      () => res.writeHead(503).end(),
    );
  }).listen(port);
  health.unref();
}
