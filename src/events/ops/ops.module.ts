import { Module } from '@nestjs/common';
import { FinanceModule } from '../../finance/finance.module.js';
import { TemplatesModule } from '../../templates/templates.module.js';
import { EventsModule } from '../events.module.js';
import { OpsAccountController, OpsController, OpsPublicController } from './ops.controller.js';
import { OpsService } from './ops.service.js';
import { TicketsService } from './tickets.service.js';

/** Payments, comms, ledger and the shared services are global. The worker loads it for the event handlers and refund hook. */
@Module({
  imports: [EventsModule, FinanceModule, TemplatesModule],
  controllers: [OpsController, OpsPublicController, OpsAccountController],
  providers: [OpsService, TicketsService],
  exports: [OpsService, TicketsService],
})
export class EventOpsModule {}
