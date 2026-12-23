export type OtpMessage = { channel: 'sms' | 'email'; to: string; text: string };

/** Implemented by comms (`comms/otp-sender.ts`). Never called inside a transaction. */
export abstract class OtpSender {
  abstract send(message: OtpMessage): Promise<void>;
}

