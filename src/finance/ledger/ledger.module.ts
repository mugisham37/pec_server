import { Global, Module } from '@nestjs/common';
import { LedgerService } from './ledger.service.js';

/** Global: every money-moving module injects LedgerService. */
@Global()
@Module({ providers: [LedgerService], exports: [LedgerService] })
export class LedgerModule {}
