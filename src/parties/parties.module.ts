import { Global, Module } from '@nestjs/common';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { AccountController } from './account/account.controller.js';
import { AccountGuard, AccountInterceptor } from './account/account.guard.js';
import { AccountService } from './account/account.service.js';
import { PartyPasskeyStore } from './account/passkey.store.js';
import { AccountSecurityService } from './account/security.service.js';
import { CommsOtpSender } from '../comms/otp-sender.js';
import { OtpSender } from './account/otp-sender.js';
import { PartiesController } from './parties.controller.js';
import { DataRequestsModule } from './data-requests.module.js';
import { PartyRecordsService } from './parties.service.js';
import { TimelineService } from './timeline.service.js';

/** Parties and their accounts. Global: other modules' `@AccountRoute()`s are guarded from here. */
@Global()
@Module({
  imports: [DataRequestsModule],
  controllers: [PartiesController, AccountController],
  providers: [
    PartyRecordsService,
    TimelineService,
    AccountService,
    AccountSecurityService,
    PartyPasskeyStore,
    { provide: OtpSender, useClass: CommsOtpSender },
    { provide: APP_GUARD, useClass: AccountGuard },
    { provide: APP_INTERCEPTOR, useClass: AccountInterceptor },
  ],
  exports: [PartyRecordsService, OtpSender],
})
export class PartiesModule {}
