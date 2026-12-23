import { Module } from '@nestjs/common';
import { FinanceModule } from '../finance/finance.module.js';
import { OperationsModule } from '../operations/operations.module.js';
import { LedgerModule } from '../finance/ledger/ledger.module.js';
import { BookRepository } from './book.repository.js';
import { DealsController } from './deals.controller.js';
import { DealsService } from './deals.service.js';
import { LandlordMoneyController } from './landlord-money.controller.js';
import { LandlordMoneyService } from './landlord-money.service.js';
import { LeasesController } from './leases.controller.js';
import { LeasesService } from './leases.service.js';
import { MaintenanceController } from './maintenance.controller.js';
import { MaintenanceService } from './maintenance.service.js';
import { PropertiesController } from './properties.controller.js';
import { PropertiesService } from './properties.service.js';

@Module({
  imports: [LedgerModule, FinanceModule, OperationsModule],
  controllers: [PropertiesController, LeasesController, LandlordMoneyController, MaintenanceController, DealsController],
  providers: [BookRepository, PropertiesService, LeasesService, LandlordMoneyService, MaintenanceService, DealsService],
  exports: [PropertiesService, LeasesService, LandlordMoneyService, BookRepository, MaintenanceService, DealsService],
})
export class RealEstateModule {}
