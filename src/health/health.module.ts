import { Module } from '@nestjs/common';
import { TerminusModule } from '@nestjs/terminus';
import { HealthController } from './health.controller.js';
import { InfraHealth } from './indicators.js';

@Module({
  // On SIGTERM, /ready answers 503 for 2 s so the load balancer drains traffic before Nest closes.
  imports: [TerminusModule.forRoot({ gracefulShutdownTimeoutMs: process.env.NODE_ENV === 'production' ? 2000 : 0 })],
  controllers: [HealthController],
  providers: [InfraHealth],
})
export class HealthModule {}
