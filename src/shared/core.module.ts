import { Global, Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { envSchema } from '../config/env.js';
import { DatabaseModule } from '../database/database.module.js';
import { Clock } from './clock.js';
import { RedisModule } from './redis.module.js';

/** Infrastructure shared by the API and the worker. Feature modules need not import it (global). */
@Global()
@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, cache: true, validationSchema: envSchema }),
    DatabaseModule,
    RedisModule,
  ],
  providers: [Clock],
  exports: [Clock],
})
export class CoreModule {}
