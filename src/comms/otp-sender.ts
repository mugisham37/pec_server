import { Injectable } from '@nestjs/common';
import { OtpSender, type OtpMessage } from '../parties/account/otp-sender.js';
import { CommsService } from './comms.service.js';

/** Sign-in codes and invite links of party accounts, recorded in messages like any other. Needs a company context. */
@Injectable()
export class CommsOtpSender extends OtpSender {
  constructor(private readonly comms: CommsService) {
    super();
  }

  async send({ channel, to, language, ...data }: OtpMessage) {
    const recipient = { ...(channel === 'sms' ? { phone: to } : { email: to }), language };
    await this.comms.send('code' in data ? 'otp.code' : 'account.invite', recipient, data, undefined, { channels: [channel] });
  }
}
