import { Module } from '@nestjs/common';
import { FinanceModule } from '../finance/finance.module.js';
import { LedgerModule } from '../finance/ledger/ledger.module.js';
import { FinanceGateway } from './finance.gateway.js';
import { InventoryService } from './inventory.service.js';
import { OrdersController } from './orders.controller.js';
import { OrdersRepository } from './orders.repository.js';
import { OrdersService } from './orders.service.js';
import { PartiesService } from './parties.service.js';
import { PaymentsHandlers } from './payments.handlers.js';
import { ProductsService } from './products.service.js';
import { PurchasesController } from './purchases.controller.js';
import { PurchasesService } from './purchases.service.js';
import { ReportsService } from './reports.service.js';
import { ReturnsService } from './returns.service.js';
import { ShopController } from './shop.controller.js';
import { StockController } from './stock.controller.js';
import { StockRepository } from './stock.repository.js';
import { StockService } from './stock.service.js';

@Module({
  imports: [LedgerModule, FinanceModule],
  controllers: [ShopController, OrdersController, PurchasesController, StockController],
  providers: [
    FinanceGateway,
    StockRepository,
    StockService,
    OrdersRepository,
    ProductsService,
    InventoryService,
    PartiesService,
    OrdersService,
    ReturnsService,
    PurchasesService,
    ReportsService,
    PaymentsHandlers,
  ],
  exports: [OrdersService, ProductsService, PartiesService, StockRepository, OrdersRepository, StockService, PurchasesService, ReturnsService, FinanceGateway],
})
export class EcommerceModule {}
