import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Mailer } from '@nestjs/mail';
import type { Env } from '../config/env.js';
import { AfricasTalkingSms, MailerEmail, PindoSms, SimulatorProvider, WhatsAppCloud, type SmsProvider } from '../providers/comms/providers.js';
import type { Channel } from './comms.rules.js';

/** shortcut: chosen by environment for every company; read per-company provider settings once that table exists. */
@Injectable()
export class CommsProviders {
  private readonly sms: SmsProvider;
  private readonly email: SmsProvider;
  private readonly whatsapp: SmsProvider;

  constructor(config: ConfigService<Env, true>, mailer: Mailer) {
    const get = <K extends keyof Env>(key: K) => config.get(key, { infer: true }) as Env[K];
    const simulator = new SimulatorProvider(get('NODE_ENV'));
    const sender = get('SMS_SENDER');
    this.sms =
      get('SMS_PROVIDER') === 'africastalking'
        ? new AfricasTalkingSms({ username: get('AT_USERNAME') ?? '', apiKey: get('AT_API_KEY') ?? '', sender })
        : get('SMS_PROVIDER') === 'pindo'
          ? new PindoSms({ token: get('PINDO_TOKEN') ?? '', sender })
          : simulator;
    this.email = new MailerEmail(mailer);
    this.whatsapp = get('WHATSAPP_TOKEN') && get('WHATSAPP_PHONE_ID') ? new WhatsAppCloud({ token: get('WHATSAPP_TOKEN')!, phoneNumberId: get('WHATSAPP_PHONE_ID')! }) : simulator;
  }

  for(channel: Exclude<Channel, 'in-app'>): SmsProvider {
    return this[channel];
  }
}
