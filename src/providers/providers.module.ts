import { Global, Module, type DynamicModule } from '@nestjs/common';
import { EbmAdapter, TinLookupAdapter } from '../shared/adapters/adapters.js';
import { ProviderRegistry } from './provider-registry.js';
import { ProvidersController } from './providers.controller.js';
import { StatusController } from './status.controller.js';

/** Global. The old EBM and TIN tokens now go through the company's configured provider. */
@Global()
@Module({
  providers: [
    ProviderRegistry,
    {
      provide: EbmAdapter,
      inject: [ProviderRegistry],
      useFactory: (registry: ProviderRegistry): EbmAdapter => ({
        issueInvoice: async (invoice) => (await registry.fiscal()).signReceipt(invoice),
        verifyReceipt: async (ebmNumber) => (await registry.fiscal()).verifyReceipt(ebmNumber),
      }),
    },
    {
      provide: TinLookupAdapter,
      inject: [ProviderRegistry],
      useFactory: (registry: ProviderRegistry): TinLookupAdapter => ({ lookup: async (tin) => (await registry.tin()).lookup(tin) }),
    },
  ],
  exports: [ProviderRegistry, EbmAdapter, TinLookupAdapter],
})
export class ProvidersModule {
  static forRoot({ worker }: { worker: boolean }): DynamicModule {
    return { module: ProvidersModule, controllers: worker ? [] : [ProvidersController, StatusController] };
  }
}
