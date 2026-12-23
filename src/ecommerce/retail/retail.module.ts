import { Module } from '@nestjs/common';
import { CheckoutModule } from '../../checkout/checkout.module.js';
import { LedgerModule } from '../../finance/ledger/ledger.module.js';
import { EcommerceModule } from '../ecommerce.module.js';
import { AccountCheckoutController, RetailAccountController } from './account.controller.js';
import { AccountRetailService } from './account.service.js';
import { CatalogueService } from './catalogue.service.js';
import { RetailController, RetailHooksController, RetailPublicController } from './controllers.js';
import { FulfilmentService } from './fulfilment.service.js';
import { PosService } from './pos.service.js';
import { PurchasingService } from './purchasing.service.js';
import { RetailSupport } from './support.js';
import { TradeService } from './trade.service.js';

@Module({
  imports: [EcommerceModule, CheckoutModule, LedgerModule],
  controllers: [RetailController, RetailPublicController, RetailAccountController, AccountCheckoutController, RetailHooksController],
  providers: [RetailSupport, CatalogueService, PosService, FulfilmentService, PurchasingService, TradeService, AccountRetailService],
})
export class RetailModule {}
