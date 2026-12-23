import type { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { NestNodeApplication } from '@nestjs/platform-node';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import helmet from 'helmet';
import { z } from 'zod';
import type { Env } from './config/env.js';
import { requestIdMiddleware } from './shared/request-context.js';

type Converted = NonNullable<ReturnType<NonNullable<NonNullable<Parameters<typeof SwaggerModule.createDocument>[2]>['standardSchemaConverter']>>>;

export function openApiDocument(app: INestApplication) {
  const doc = new DocumentBuilder().setTitle('PEC API').setVersion('1.0').addCookieAuth('pec_session').build();
  return SwaggerModule.createDocument(app, doc, {
    // Money and dates have no JSON Schema form of their own: they travel as strings.
    standardSchemaConverter: (schema, { schemaType }) => {
      if (!(schema instanceof z.ZodType)) return undefined;
      const json = z.toJSONSchema(schema, {
        io: schemaType,
        target: 'openapi-3.0',
        unrepresentable: 'any',
        override: ({ zodSchema, jsonSchema }) => {
          if (['bigint', 'date'].includes(zodSchema._zod.def.type)) jsonSchema.type = 'string';
        },
      });
      // Recursive schemas (free JSON) become "anything": their $defs names would collide between routes.
      const flat = JSON.parse(JSON.stringify(json, (key, value) => (key === '$defs' ? undefined : value?.$ref ? {} : value))) as Converted['schema'];
      return { schema: flat, components: {} };
    },
  });
}

/** HTTP bootstrap shared by main.ts and e2e tests; call before `app.init()`/`listen()`. */
export function configureApp(app: INestApplication): ConfigService<Env, true> {
  const config = app.get<ConfigService<Env, true>>(ConfigService);

  app.use(requestIdMiddleware);
  app.use(helmet());
  // Imports post up to 5,000 rows as JSON; files themselves go straight to storage.
  (app as NestNodeApplication).useBodyParser('json', { limit: '5mb' });
  app.enableCors({
    origin: [...new Set([config.get('APP_ORIGIN', { infer: true }), ...config.get('CORS_ORIGINS', { infer: true })])],
    credentials: true,
  });
  app.setGlobalPrefix('api/v1', { exclude: ['health', 'ready', 'api/{*path}'] });
  app.enableShutdownHooks();

  if (config.get('SWAGGER_ENABLED', { infer: true }) && config.get('NODE_ENV', { infer: true }) !== 'production') {
    SwaggerModule.setup('docs', app, () => openApiDocument(app));
  }
  return config;
}
