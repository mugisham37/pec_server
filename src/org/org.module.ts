import { Module } from '@nestjs/common';
import { CompanyBootstrapService } from './company-bootstrap.service.js';
import { CompanyService } from './company.service.js';
import { DepartmentsService } from './departments.service.js';
import { NumberFormatsService } from './number-formats.service.js';
import { OrgController } from './org.controller.js';
import { SetupService } from './setup.service.js';
import { TaxRatesService } from './tax-rates.service.js';

@Module({
  controllers: [OrgController],
  providers: [CompanyService, DepartmentsService, NumberFormatsService, TaxRatesService, SetupService, CompanyBootstrapService],
  exports: [TaxRatesService, CompanyBootstrapService],
})
export class OrgModule {}
