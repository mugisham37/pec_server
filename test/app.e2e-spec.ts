import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import { NodeAdapter } from '@nestjs/platform-node';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';

// Needs Postgres and Redis (pnpm db:up).
describe('Health (e2e)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication(new NodeAdapter());
    configureApp(app);
    await app.init();
  });

  afterAll(() => app.close());

  it('GET /health is up without touching the database', () =>
    request(app.getHttpServer()).get('/health').expect(200, { status: 'ok' }));

  it('GET /ready checks the database', async () => {
    const res = await request(app.getHttpServer()).get('/ready').expect(200);
    expect(res.body.info.database.status).toBe('up');
    expect(res.body.info.redis.status).toBe('up');
  });
});
