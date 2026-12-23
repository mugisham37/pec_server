import { Module } from '@nestjs/common';
import { KpiController } from './kpi.controller.js';
import { KpiService } from './kpi.service.js';

@Module({ controllers: [KpiController], providers: [KpiService] })
export class AnalyticsModule {}
