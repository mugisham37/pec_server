import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { createLogger } from './shared/request-context.js';
import { WorkerModule } from './worker.module.js';

// The open Redis connection keeps this process alive until SIGTERM.
const app = await NestFactory.createApplicationContext(WorkerModule, { logger: createLogger() });
app.enableShutdownHooks();
new Logger('Worker').log('Worker started');
