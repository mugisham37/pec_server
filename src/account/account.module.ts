import { Module } from '@nestjs/common';
import { DataRequestsModule } from '../parties/data-requests.module.js';
import { AccountCoreController } from './account-core.controller.js';
import { AccountCoreService } from './account-core.service.js';

@Module({ imports: [DataRequestsModule], controllers: [AccountCoreController], providers: [AccountCoreService] })
export class AccountModule {}
