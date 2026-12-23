import { Injectable } from '@nestjs/common';
import { OtpSender, type OtpMessage } from '../parties/account/otp-sender.js';
import { CompanyContext } from '../shared/tenancy.js';
import { CommsProviders } from './comms.providers.js';
import { CommsService } from './comms.service.js';

/** Sign-in codes and invite links of party accounts. */
@Injectable()
export class CommsOtpSender extends OtpSender {
  constructor(
    private readonly comms: CommsService,
    private readonly providers: CommsProviders,
  ) {
    super();
  }

  async send({ channel, to, text }: OtpMessage) {
    const subject = 'Your PEC account';
    // Signed-out code requests have no company to record the message under: straight to the provider.
    if (!CompanyContext.get()) return void (await this.providers.for(channel).send({ to, subject, body: text }));
    await this.comms.send('account.invite', channel === 'sms' ? { phone: to } : { email: to }, {}, undefined, { channels: [channel], subject, text });
  }
}
