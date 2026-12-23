import { AsyncLocalStorage } from 'node:async_hooks';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { ConsoleLogger, Logger, type ConsoleLoggerOptions } from '@nestjs/common';
import { uuidv7 } from './ids.js';
import { countRequest } from './request-stats.js';

const requestIds = new AsyncLocalStorage<string>();
export const currentRequestId = () => requestIds.getStore();

/** Adopts a well-formed x-request-id (or makes one), echoes it, and logs one line per request. */
export function requestIdMiddleware(req: IncomingMessage, res: ServerResponse, next: () => void) {
  const incoming = req.headers['x-request-id'];
  const id = typeof incoming === 'string' && /^[\w.-]{8,128}$/.test(incoming) ? incoming : uuidv7();
  const started = performance.now();
  res.setHeader('x-request-id', id);
  res.on('finish', () => {
    // path only: query strings can carry tokens and personal data
    const path = (req.url ?? '').split('?')[0];
    if (path === '/health' || path === '/ready') return;
    countRequest(res.statusCode);
    requestIds.run(id, () =>
      new Logger('Http').log(`${req.method} ${path} ${res.statusCode} ${Math.round(performance.now() - started)}ms`),
    );
  });
  requestIds.run(id, next);
}

export class AppLogger extends ConsoleLogger {
  constructor(options: ConsoleLoggerOptions = {}) {
    super(options);
  }

  protected override getJsonLogObject(...args: Parameters<ConsoleLogger['getJsonLogObject']>) {
    const requestId = currentRequestId();
    return { ...super.getJsonLogObject(...args), ...(requestId && { requestId }) };
  }
}

export function createLogger() {
  const isProd = process.env.NODE_ENV === 'production';
  return new AppLogger({
    json: isProd,
    logLevels: isProd ? ['log', 'warn', 'error', 'fatal'] : undefined,
    redact: ['password', 'authorization', 'cookie', 'token', 'secret'],
  });
}
