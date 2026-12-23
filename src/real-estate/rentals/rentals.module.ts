import { Module } from '@nestjs/common';
import { LedgerModule } from '../../finance/ledger/ledger.module.js';
import { TemplatesModule } from '../../templates/templates.module.js';
import { RealEstateModule } from '../real-estate.module.js';
import { AssociationsService } from './associations.service.js';
import { BillingService } from './billing.service.js';
import { MarketService } from './market.service.js';
import { OwnersService } from './owners.service.js';
import { PortalService } from './portal.service.js';
import { AccountRentalsController, PublicRentalsController, RentalsController } from './rentals.controllers.js';
import { RentalsService } from './rentals.service.js';
import { TenancyService } from './tenancy.service.js';
import { UpkeepService } from './upkeep.service.js';

/** In the worker too: it runs the daily job and books provider payments. Controllers are inert there. */
@Module({
  imports: [LedgerModule, RealEstateModule, TemplatesModule],
  controllers: [RentalsController, PublicRentalsController, AccountRentalsController],
  providers: [AssociationsService, RentalsService, MarketService, TenancyService, BillingService, UpkeepService, OwnersService, PortalService],
  exports: [RentalsService],
})
export class RentalsModule {}
