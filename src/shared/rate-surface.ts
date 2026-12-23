export type RateSurface = 'staff' | 'public' | 'account' | 'platform' | 'hooks';

/** Multiples of THROTTLE_LIMIT: browsing is chatty, an account is one person, webhooks come in bursts from few IPs. */
export const SURFACE_FACTOR: Record<RateSurface, number> = { staff: 1, public: 3, account: 1, platform: 2, hooks: 10 };

export function rateSurface(url = ''): RateSurface {
  const m = /^\/api\/(public|account|platform|hooks)\b/.exec(url);
  return (m?.[1] as RateSurface | undefined) ?? 'staff';
}
