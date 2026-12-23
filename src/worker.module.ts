import { CalendarSourcesModule } from './calendar/calendar.sources.js';
import { RentalsModule } from './real-estate/rentals/rentals.module.js';
import { EventOpsModule } from './events/ops/ops.module.js';
import { AccountSummaryModule } from './account/summary.js';
import { DataRequestsModule } from './parties/data-requests.module.js';
import { PaymentsModule } from './payments/payments.module.js';
import { ProvidersModule } from './providers/providers.module.js';
import { EcommerceModule } from './ecommerce/ecommerce.module.js';
import { FinanceModule } from './finance/finance.module.js';
import { JobsModule } from './jobs/jobs.module.js';
import { EventsModule } from './events/events.module.js';
import { ComplianceModule } from './compliance/compliance.module.js';
import { LedgerModule } from './finance/ledger/ledger.module.js';
import { Module } from '@nestjs/common';
import { OperationsJobsModule } from './operations/operations-jobs.module.js';
import { CoreModule } from './shared/core.module.js';
import { SharedServicesModule } from './shared/services.module.js';
import { ImportsModule } from './imports/imports.module.js';

/** Background processors: outbox consumers, imports and scheduled jobs (src/jobs). */
@Module({ imports: [CalendarSourcesModule, JobsModule, ComplianceModule, CoreModule, SharedServicesModule.forRoot({ worker: true }), OperationsJobsModule, LedgerModule, FinanceModule, ImportsModule, EventsModule, EcommerceModule, ProvidersModule.forRoot({ worker: true }), PaymentsModule.forRoot({ worker: true }), AccountSummaryModule, DataRequestsModule, EventOpsModule, RentalsModule] })
export class WorkerModule {}
