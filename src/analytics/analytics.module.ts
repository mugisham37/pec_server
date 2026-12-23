import { Module } from '@nestjs/common';
import { ForecastService } from './forecast.service.js';
import { ForecastController, KpiController } from './kpi.controller.js';
import { KpiService } from './kpi.service.js';

@Module({ controllers: [KpiController, ForecastController], providers: [KpiService, ForecastService] })
export class AnalyticsModule {}
