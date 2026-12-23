import { CalendarSourcesModule } from './calendar/calendar.sources.js';
import { RentalsModule } from './real-estate/rentals/rentals.module.js';
import { EventOpsModule } from './events/ops/ops.module.js';
import { RetailModule } from './ecommerce/retail/retail.module.js';
import { AccountModule } from './account/account.module.js';
import { AccountSummaryModule } from './account/summary.js';
import { CalendarModule } from './calendar/calendar.module.js';
import { HrModule } from './hr/hr.module.js';
import { PaymentsModule } from './payments/payments.module.js';
import { ProvidersModule } from './providers/providers.module.js';
import { CheckoutModule } from './checkout/checkout.module.js';
import { LocationsModule } from './locations/locations.module.js';
import { AnalyticsModule } from './analytics/analytics.module.js';
import { CommsModule } from './comms/comms.module.js';
import { TemplatesModule } from './templates/templates.module.js';
import { WorkModule } from './work/work.module.js';
import { PartiesModule } from './parties/parties.module.js';
import { EcommerceModule } from './ecommerce/ecommerce.module.js';
import { FinanceModule } from './finance/finance.module.js';
import { RealEstateModule } from './real-estate/real-estate.module.js';
import { EventsModule } from './events/events.module.js';
import { ComplianceModule } from './compliance/compliance.module.js';
import { LedgerModule } from './finance/ledger/ledger.module.js';
import { Module, StandardSchemaValidationPipe } from '@nestjs/common';
import { APP_FILTER, APP_PIPE } from '@nestjs/core';
import { IdentityModule } from './identity/identity.module.js';
import { OrgModule } from './org/org.module.js';
import { OperationsModule } from './operations/operations.module.js';
import { PlatformModule } from './platform/platform.module.js';
import { CompanyBillingModule } from './platform/billing.module.js';
import { AuthModule } from './shared/auth/auth.module.js';
import { HealthModule } from './health/health.module.js';
import { CoreModule } from './shared/core.module.js';
import { SharedServicesModule } from './shared/services.module.js';
import { ProblemFilter } from './shared/problem.filter.js';
import { RateLimitModule } from './shared/rate-limit.module.js';
import { ImportsModule } from './imports/imports.module.js';
import { RecordsModule } from './records/records.module.js';

@Module({
  // SharedServicesModule comes before anything that registers a global interceptor, so idempotency stays outermost.
  imports: [CoreModule, SharedServicesModule.forRoot({ worker: false }), OperationsModule, RateLimitModule, AuthModule, LedgerModule, FinanceModule, IdentityModule, OrgModule, PlatformModule, RealEstateModule, RentalsModule, ComplianceModule, HealthModule, ImportsModule, RecordsModule, EventsModule, EcommerceModule, PartiesModule, CommsModule, TemplatesModule, WorkModule, AnalyticsModule, LocationsModule, CheckoutModule, ProvidersModule.forRoot({ worker: false }), PaymentsModule.forRoot({ worker: false }), AccountSummaryModule, CalendarSourcesModule, AccountModule, CalendarModule, HrModule, EventOpsModule, RetailModule, CompanyBillingModule],
  providers: [
    { provide: APP_PIPE, useFactory: () => new StandardSchemaValidationPipe() },
    { provide: APP_FILTER, useClass: ProblemFilter },
  ],
})
export class AppModule {}
