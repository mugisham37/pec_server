export const CODE_TTL_MS = 10 * 60_000;
export const INVITE_TTL_MS = 72 * 3_600_000;
export const MAX_ATTEMPTS = 5;
export const LIMITS = { resendMs: 60_000, perHour: 5, perIpHour: 20 };

/** `sent`: when codes went to this phone/email in the last hour; `fromIp`: count for the caller's IP in that hour. */
export function otpThrottle(sent: Date[], fromIp: number, now: Date): string | undefined {
  if (sent.some((at) => now.getTime() - at.getTime() < LIMITS.resendMs)) return 'Wait a minute before asking for another code.';
  if (sent.length >= LIMITS.perHour || fromIp >= LIMITS.perIpHour) return 'Too many codes requested. Try again in an hour.';
  return undefined;
}
