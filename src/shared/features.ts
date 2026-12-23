import { Injectable } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, eq } from 'drizzle-orm';
import type { Database } from '../database/database.module.js';
import { companies, companyFeatures } from '../database/schema/platform.js';
import { CacheBus } from './cache-bus.js';
import { AppError } from './errors.js';
import { TtlCache } from './ttl-cache.js';

export const FEATURES = ['real-estate', 'events', 'ecommerce'] as const;
export type Feature = (typeof FEATURES)[number];
export const isFeature = (v: string): v is Feature => (FEATURES as readonly string[]).includes(v);

type Surface = 'public' | 'account' | 'staff';
const PATHS: Record<Surface, [Feature, RegExp][]> = {
  // Only `@SignedIn` staff routes need this; `@Can` routes are told by their module.
  staff: [
    ['real-estate', /^(leases|rent-receipts|landlords|commission-rules|properties|units|tenants|maintenance|deals)\b/],
    ['events', /^(events\/(?!stream)|ticket|venues)/],
    ['ecommerce', /^(ecommerce|shop|pos|products|orders|customers|suppliers|stock)\b/],
  ],
  public: [
    ['events', /^(events|queue|tickets|catalog\/events)\b/],
    ['ecommerce', /^(catalog\/(products|categories)|track|shop)\b/],
    ['real-estate', /^(listings|properties|units|applications|leads)\b/],
  ],
  account: [
    ['real-estate', /^(rent|receipts|lease|maintenance|move-out|utilities|portfolio|tax|owner|contractor)\b/],
    ['events', /^(tickets|transfers|waitlist)\b/],
    ['ecommerce', /^(orders|returns|loyalty|addresses|business|customer|checkout|supplier\/(purchase-orders|deliveries|quotes))\b/],
  ],
};

/** Which module a public or account URL belongs to; staff routes are told by their `@Can` module. */
export function featureOfPath(url: string): { surface: Surface; feature: Feature } | undefined {
  const m = /^\/api\/(?:(public|account)\/)?v1\/([^?]*)/.exec(url);
  if (!m) return undefined;
  const surface = (m[1] ?? 'staff') as Surface;
  const feature = PATHS[surface].find(([, re]) => re.test(m[2]!))?.[0];
  return feature && { surface, feature };
}

/** Which modules a company has switched off. A disabled module answers 404. */
@Injectable()
export class FeatureService {
  private readonly disabled = new TtlCache<Set<string>>(10_000);

  constructor(
    @InjectDrizzle() private readonly db: Database,
    bus: CacheBus,
  ) {
    bus.on(() => this.disabled.clear());
  }

  async assert(companyId: string, feature: Feature) {
    const off = await this.disabled.get(companyId, async () => {
      const rows = await this.db
        .select({ feature: companyFeatures.feature })
        .from(companyFeatures)
        .where(and(eq(companyFeatures.companyId, companyId), eq(companyFeatures.enabled, false)));
      return new Set(rows.map((r) => r.feature));
    });
    if (off.has(feature)) throw new AppError('not-found', 'Not found.');
  }

  /** The company an anonymous request is about (same rule as PublicCompanyInterceptor). */
  async publicCompany(slug: string | undefined) {
    const rows = await this.db
      .select({ id: companies.id })
      .from(companies)
      .where(and(eq(companies.status, 'active'), slug ? eq(companies.slug, slug) : undefined))
      .limit(2);
    return rows.length === 1 ? rows[0]!.id : undefined;
  }
}
