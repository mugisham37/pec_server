import { ConsoleLogger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { NodeAdapter } from '@nestjs/platform-node';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import helmet from 'helmet';
import { AppModule } from './app.module.js';
import type { Env } from './config/env.js';

const isProd = process.env.NODE_ENV === 'production';

const app = await NestFactory.create(
  AppModule,
  new NodeAdapter({ trustProxy: 'loopback' }),
  {
    logger: new ConsoleLogger({
      json: isProd,
      logLevels: isProd ? ['log', 'warn', 'error', 'fatal'] : undefined,
      redact: ['password', 'authorization', 'cookie', 'token'],
    }),
  },
);
const config = app.get<ConfigService<Env, true>>(ConfigService);

app.use(helmet());
app.enableCors({
  origin: config.get('CORS_ORIGINS', { infer: true }),
  credentials: true,
});
app.setGlobalPrefix('api', { exclude: ['health', 'ready'] });
app.enableShutdownHooks();

if (config.get('SWAGGER_ENABLED', { infer: true })) {
  const doc = new DocumentBuilder()
    .setTitle('PEC API')
    .setVersion('1.0')
    .addBearerAuth()
    .build();
  SwaggerModule.setup('docs', app, () =>
    SwaggerModule.createDocument(app, doc),
  );
}

const server = app.getHttpServer();
server.keepAliveTimeout = 65_000; // above typical load-balancer idle timeout (60 s)
server.headersTimeout = 66_000;

await app.listen(config.get('PORT', { infer: true }), '0.0.0.0');
