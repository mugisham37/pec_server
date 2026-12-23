import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { CheckoutModule } from '../checkout/checkout.module.js';
import { RealEstateJobsModule } from '../real-estate/real-estate-jobs.module.js';
import { KpiService } from '../analytics/kpi.service.js';
import { CompanyBillingModule } from '../platform/billing.module.js';
import { RentalsModule } from '../real-estate/rentals/rentals.module.js';
import { CompanyJobs } from './company-jobs.service.js';
import { JOBS_QUEUE, JobsProcessor } from './jobs.processor.js';

/** Worker only. */
@Module({
  imports: [CompanyBillingModule, RentalsModule, BullModule.registerQueue({ name: JOBS_QUEUE }), RealEstateJobsModule, CheckoutModule],
  providers: [CompanyJobs, KpiService, JobsProcessor],
})
export class JobsModule {}
