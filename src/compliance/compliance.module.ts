import { Module } from '@nestjs/common';
import { LedgerModule } from '../finance/ledger/ledger.module.js';
import { OrgModule } from '../org/org.module.js';
import { ContractsController } from './contracts.controller.js';
import { ContractsService } from './contracts.service.js';
import { PayrollService } from './payroll.service.js';
import { TaxExtraService } from './tax-extra.service.js';
import { TaxesController } from './taxes.controller.js';
import { TaxesService } from './taxes.service.js';

/** A10: taxes (catalog §8.1) and contracts (§8.2). */
@Module({
  imports: [LedgerModule, OrgModule],
  controllers: [TaxesController, ContractsController],
  providers: [TaxesService, TaxExtraService, PayrollService, ContractsService],
})
export class ComplianceModule {}
