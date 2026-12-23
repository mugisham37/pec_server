import { Controller, Get } from '@nestjs/common';
import { HealthCheck, HealthCheckService } from '@nestjs/terminus';
import { SkipThrottle } from '@nestjs/throttler';
import { Public } from '../shared/auth/decorators.js';
import { InfraHealth } from './indicators.js';

@Public()
@SkipThrottle()
@Controller()
export class HealthController {
  constructor(
    private readonly health: HealthCheckService,
    private readonly infra: InfraHealth,
  ) {}

  /** Liveness: the process is up. Never touches dependencies. */
  @Get('health')
  live() {
    return { status: 'ok' };
  }

  /** Readiness: database and Redis reachable. 503 otherwise. */
  @Get('ready')
  @HealthCheck({ swaggerDocumentation: false }) // terminus require()s swagger mid ESM load → TDZ crash at boot
  ready() {
    return this.health.check([() => this.infra.database(), () => this.infra.cache()]);
  }
}
