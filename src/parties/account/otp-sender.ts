export type OtpMessage = { channel: 'sms' | 'email'; to: string; language?: 'en' | 'rw' | 'fr' } & ({ code: string; minutes: number } | { link: string });

/** Implemented by comms (`comms/otp-sender.ts`). Never called inside a transaction. */
export abstract class OtpSender {
  abstract send(message: OtpMessage): Promise<void>;
}

