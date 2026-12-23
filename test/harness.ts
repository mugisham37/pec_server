import { createHmac, randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { NodeAdapter } from '@nestjs/platform-node';
import { Test } from '@nestjs/testing';
import pg from 'pg';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';

export const PASSWORD = 'e2e-Password-2026';

export async function boot() {
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const app = moduleRef.createNestApplication(new NodeAdapter({ trustProxy: 'loopback' }), { logger: ['error'], rawBody: true });
  configureApp(app);
  await app.init();
  await app.listen(0, '127.0.0.1');
  return app;
}

export async function sql<T = Record<string, string>>(text: string, params: unknown[] = []) {
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    return (await client.query(text, params)).rows as T[];
  } finally {
    await client.end();
  }
}

/** RFC 6238, the parameters authenticator apps use. `offset` picks a neighbouring 30 s step. */
export function totp(uri: string, offset = 0) {
  const secret = new URL(uri).searchParams.get('secret')!;
  const bits = [...secret].map((c) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5, '0')).join('');
  const key = Buffer.from(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000) + offset));
  const h = createHmac('sha1', key).update(counter).digest();
  const at = h[h.length - 1]! & 15;
  return String((h.readUInt32BE(at) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';
let clientNo = 0;

/** A browser stand-in: its own cookies, CSRF header and IP. Cookies are kept by hand because they are `Secure`. */
export class Client {
  private cookies = new Map<string, string>();
  private readonly ip = `10.1.${Math.floor(++clientNo / 250)}.${clientNo % 250}`;

  constructor(private readonly app: INestApplication) {}

  async send(method: Method, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<request.Response> {
    const req = request(this.app.getHttpServer())[method](path.startsWith("/health") || path === "/ready" || path.startsWith("/api/") ? path : `/api/v1${path}`);
    void req.set('x-forwarded-for', this.ip);
    if (this.cookies.size) void req.set('cookie', [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; '));
    const csrf = this.cookies.get('pec_csrf');
    if (csrf) void req.set('x-csrf-token', csrf);
    void req.set(headers);
    const res = await (body === undefined ? req : req.send(body as object));
    for (const line of [res.headers['set-cookie'] ?? []].flat()) {
      const [pair] = line.split(';');
      const at = pair!.indexOf('=');
      this.cookies.set(pair!.slice(0, at), pair!.slice(at + 1));
    }
    return res;
  }

  private async ok(method: Method, path: string, body?: unknown, headers?: Record<string, string>) {
    const res = await this.send(method, path, body, headers);
    if (res.status >= 300) throw new Error(`${method.toUpperCase()} ${path} → ${res.status} ${res.text}`);
    return res.body;
  }

  get = (path: string) => this.ok('get', path);
  patch = (path: string, body: unknown, headers?: Record<string, string>) => this.ok('patch', path, body, headers);
  put = (path: string, body: unknown) => this.ok('put', path, body);
  /** Every POST carries a fresh Idempotency-Key; routes that don't need one ignore it. */
  post = (path: string, body: unknown = {}, key: string = randomUUID()) => this.ok('post', path, body, { 'idempotency-key': key });

  /** Signs in; a role that needs 2-step verification enrols on the way. */
  static async signIn(app: INestApplication, email: string, password = PASSWORD) {
    const client = new Client(app);
    const res = await client.post('/auth/sign-in', { email, password });
    if (res.status === 'invalid' || res.status === 'locked') throw new Error(`sign-in ${email}: ${res.status}`);
    const me = await client.get('/me');
    if (['ceo', 'finance-manager', 'system-admin'].includes(me.user?.role ?? me.role)) {
      const setup = await client.post('/me/2fa/setup');
      await client.post('/me/2fa/enable', { code: totp(setup.uri ?? setup.otpauthUrl) });
      await client.get('/me');
    }
    return client;
  }
}
