import { Module } from '@nestjs/common';
import { BookRepository } from './book.repository.js';
import { LateFeesService } from './late-fees.service.js';
import { RentReminderHandler } from './reminders.handler.js';

/** Worker side: the reminder sender and the late-fee hook A12 schedules. */
@Module({ providers: [BookRepository, LateFeesService, RentReminderHandler], exports: [LateFeesService] })
export class RealEstateJobsModule {}
