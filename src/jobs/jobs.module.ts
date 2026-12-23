import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { RealEstateJobsModule } from '../real-estate/real-estate-jobs.module.js';
import { CompanyJobs } from './company-jobs.service.js';
import { JOBS_QUEUE, JobsProcessor } from './jobs.processor.js';

/** Worker only. */
@Module({
  imports: [BullModule.registerQueue({ name: JOBS_QUEUE }), RealEstateJobsModule],
  providers: [CompanyJobs, JobsProcessor],
})
export class JobsModule {}
