import { Module } from '@nestjs/common';
import { EcommerceModule } from '../ecommerce/ecommerce.module.js';
import { EventsModule } from '../events/events.module.js';
import { CatalogService } from './catalog.service.js';
import { CheckoutService } from './checkout.service.js';
import { HoldStore } from './holds.js';
import { PublicController } from './public.controller.js';
import { SellingService } from './selling.service.js';
import { SellingController } from './staff.controller.js';
import { WaitingRoom } from './waiting-room.js';

@Module({
  imports: [EcommerceModule, EventsModule],
  controllers: [PublicController, SellingController],
  providers: [SellingService, CheckoutService, CatalogService, HoldStore, WaitingRoom],
  exports: [CheckoutService, SellingService],
})
export class CheckoutModule {}
