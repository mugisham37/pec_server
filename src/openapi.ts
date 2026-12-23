import { writeFile } from 'node:fs/promises';
import { NestFactory } from '@nestjs/core';
import { NodeAdapter } from '@nestjs/platform-node';
import { AppModule } from './app.module.js';
import { inferResponses } from './shared/openapi-infer.js';
import { configureApp, openApiDocument } from './app.setup.js';

/** Writes openapi.json without listening; pec_web's `pnpm gen:api` reads it. Needs the env (and Redis). */
const app = await NestFactory.create(AppModule, new NodeAdapter(), { logger: ['error'] });
configureApp(app);
await app.init();
const document = openApiDocument(app);
const inferred = inferResponses();
for (const path of Object.values(document.paths)) {
  for (const operation of Object.values(path) as { operationId?: string; responses: Record<string, { description?: string; content?: object }> }[]) {
    const schema = inferred.get((operation.operationId ?? '').replace(/\[\d+\]$/, ''));
    const status = Object.keys(operation.responses).find((code) => code.startsWith('2'));
    if (!schema || !status || status === '204' || operation.responses[status]!.content) continue;
    operation.responses[status] = { description: '', content: { 'application/json': { schema } } };
  }
}
await writeFile(process.argv[2] ?? 'openapi.json', JSON.stringify(document, null, 1));
await app.close();
process.exit(0);
