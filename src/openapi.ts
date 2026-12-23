import { writeFile } from 'node:fs/promises';
import { NestFactory } from '@nestjs/core';
import { NodeAdapter } from '@nestjs/platform-node';
import { AppModule } from './app.module.js';
import { configureApp, openApiDocument } from './app.setup.js';

/** Writes openapi.json without listening; pec_web's `pnpm gen:api` reads it. Needs the env (and Redis). */
const app = await NestFactory.create(AppModule, new NodeAdapter(), { logger: ['error'] });
configureApp(app);
await app.init();
await writeFile(process.argv[2] ?? 'openapi.json', JSON.stringify(openApiDocument(app), null, 1));
await app.close();
process.exit(0);
