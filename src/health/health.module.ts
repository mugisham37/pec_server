import { Module } from '@nestjs/common';
import { TerminusModule } from '@nestjs/terminus';
import {
  DatabaseHealthIndicator,
  HealthController,
} from './health.controller.js';

@Module({
  // On SIGTERM, /ready answers 503 for 2 s so the load balancer drains traffic before Nest closes.
  imports: [TerminusModule.forRoot({ gracefulShutdownTimeoutMs: 2000 })],
  controllers: [HealthController],
  providers: [DatabaseHealthIndicator],
})
export class HealthModule {}
