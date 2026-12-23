import { Injectable, Logger } from '@nestjs/common';

export abstract class SmsAdapter {
  abstract send(phone: string, text: string): Promise<void>;
}

/** shortcut: logs only, plug a real SMS gateway in before production. No number or text in logs. */
@Injectable()
export class LogSmsAdapter extends SmsAdapter {
  async send(_phone: string, text: string) {
    new Logger('Sms').warn(`SMS not sent (mock), ${text.length} characters`);
  }
}
