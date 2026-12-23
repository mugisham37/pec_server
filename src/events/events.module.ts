import { Module } from '@nestjs/common';
import { BoxOfficeService } from './box-office.service.js';
import { CheckInService } from './checkin.service.js';
import { EventsReadService } from './events-read.service.js';
import { EventsController, TicketingController } from './events.controller.js';
import { EventsRepository } from './events.repository.js';
import { EventsService } from './events.service.js';

/** LedgerService and the shared services come from global modules. */
@Module({
  controllers: [EventsController, TicketingController],
  providers: [EventsRepository, EventsService, EventsReadService, BoxOfficeService, CheckInService],
  exports: [EventsRepository, BoxOfficeService, CheckInService],
})
export class EventsModule {}
