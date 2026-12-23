import { Global, Module, type DynamicModule } from '@nestjs/common';
import { EcommerceModule } from '../ecommerce/ecommerce.module.js';
import { EventsModule } from '../events/events.module.js';
import { OperationsModule } from '../operations/operations.module.js';
import { RealEstateModule } from '../real-estate/real-estate.module.js';
import { HooksController } from './hooks.controller.js';
import { AccountMethodsController, PartyMethodsController, AccountPaymentsController, MomoRequestsController, PaymentIntentsController, PayNowController } from './payments.controller.js';
import { PaymentMethodsService } from './methods.service.js';
import { PaymentsService } from './payments.service.js';
import { PurposeHandlers } from './purpose.handlers.js';
import { PaymentPurposeRegistry } from './purpose.js';
import { WebhooksService } from './webhooks.service.js';

/** Global so checkout and account modules can create intents and register purposes. */
@Global()
@Module({
  imports: [RealEstateModule, EcommerceModule, EventsModule, OperationsModule],
  providers: [PaymentPurposeRegistry, PaymentsService, PaymentMethodsService, PurposeHandlers],
  exports: [PaymentPurposeRegistry, PaymentsService, PaymentMethodsService],
})
export class PaymentsModule {
  static forRoot({ worker }: { worker: boolean }): DynamicModule {
    return {
      module: PaymentsModule,
      controllers: worker ? [] : [PaymentIntentsController, PayNowController, PartyMethodsController, AccountMethodsController, MomoRequestsController, AccountPaymentsController, HooksController],
      providers: worker ? [] : [WebhooksService],
    };
  }
}
