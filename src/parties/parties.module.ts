import { Global, Module } from '@nestjs/common';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { AccountController } from './account/account.controller.js';
import { AccountGuard, AccountInterceptor } from './account/account.guard.js';
import { AccountService } from './account/account.service.js';
import { CommsOtpSender } from '../comms/otp-sender.js';
import { OtpSender } from './account/otp-sender.js';
import { PartiesController } from './parties.controller.js';
import { PartyRecordsService } from './parties.service.js';

/** Parties and their accounts. Global: other modules' `@AccountRoute()`s are guarded from here. */
@Global()
@Module({
  controllers: [PartiesController, AccountController],
  providers: [
    PartyRecordsService,
    AccountService,
    { provide: OtpSender, useClass: CommsOtpSender },
    { provide: APP_GUARD, useClass: AccountGuard },
    { provide: APP_INTERCEPTOR, useClass: AccountInterceptor },
  ],
  exports: [PartyRecordsService, OtpSender],
})
export class PartiesModule {}
