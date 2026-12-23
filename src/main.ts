import { NestFactory } from '@nestjs/core';
import { NodeAdapter } from '@nestjs/platform-node';
import { AppModule } from './app.module.js';
import { configureApp } from './app.setup.js';
import { createLogger } from './shared/request-context.js';

// Behind a load balancer set TRUST_PROXY (hop count or subnet name) so rate limits see real client IPs.
const trustProxy = (v = 'loopback') => (/^\d+$/.test(v) ? (_: string, hop: number) => hop < Number(v) : v);

const app = await NestFactory.create(AppModule, new NodeAdapter({ trustProxy: trustProxy(process.env.TRUST_PROXY) }), {
  logger: createLogger(),
  rawBody: true, // webhook signatures are computed over the bytes received
});
const config = configureApp(app);

const server = app.getHttpServer();
server.keepAliveTimeout = 65_000; // above typical load-balancer idle timeout (60 s)
server.headersTimeout = 66_000;

await app.listen(config.get('PORT', { infer: true }), '0.0.0.0');
