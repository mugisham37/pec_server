import type { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { NestNodeApplication } from '@nestjs/platform-node';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import helmet from 'helmet';
import type { Env } from './config/env.js';
import { requestIdMiddleware } from './shared/request-context.js';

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
    const doc = new DocumentBuilder().setTitle('PEC API').setVersion('1.0').addCookieAuth('pec_session').build();
    SwaggerModule.setup('docs', app, () => SwaggerModule.createDocument(app, doc));
  }
  return config;
}
