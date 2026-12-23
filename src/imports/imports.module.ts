import { Module } from '@nestjs/common';
import { EcommerceModule } from '../ecommerce/ecommerce.module.js';
import { RealEstateModule } from '../real-estate/real-estate.module.js';
import { LedgerModule } from '../finance/ledger/ledger.module.js';
import { Importers } from './importers.js';
import { ImportsController } from './imports.controller.js';
import { ImportsRepository } from './imports.repository.js';
import { ImportsService } from './imports.service.js';

/** The worker imports this too: it runs the `import.run` handler (the controller is not served there). */
@Module({ imports: [LedgerModule, RealEstateModule, EcommerceModule], controllers: [ImportsController], providers: [ImportsRepository, Importers, ImportsService] })
export class ImportsModule {}
