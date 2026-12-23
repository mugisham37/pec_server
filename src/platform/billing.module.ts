import { Module } from '@nestjs/common';
import { LedgerModule } from '../finance/ledger/ledger.module.js';
import { BillingController } from './billing.controller.js';
import { CompanyBillingService } from './billing.service.js';

/** In the worker too: it runs the billing job and books provider payments. The controller is inert there. */
@Module({ imports: [LedgerModule], controllers: [BillingController], providers: [CompanyBillingService], exports: [CompanyBillingService] })
export class CompanyBillingModule {}
