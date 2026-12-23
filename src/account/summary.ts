import { Global, Injectable, Logger, Module } from '@nestjs/common';

/** One thing the account home should put in front of the person (S98). */
export type UrgentItem = {
  title: string;
  detail?: string;
  /** A page under /account. */
  href: string;
  /** Lower comes first: 0 money overdue or happening today, 1 waiting on the person, 2 nice to know. */
  priority: 0 | 1 | 2;
};

/**
 * Implemented once per business. Register in `onModuleInit`:
 * `registry.register({ key: 'rent', urgent: (partyId) => ... })`.
 * Called inside the account request (CompanyContext and AccountContext are set); scope every query by `partyId`.
 */
export interface AccountSummaryProvider {
  readonly key: string;
  urgent(partyId: string): Promise<UrgentItem[]>;
}

@Injectable()
export class AccountSummaryRegistry {
  private readonly providers = new Map<string, AccountSummaryProvider>();

  register(provider: AccountSummaryProvider) {
    this.providers.set(provider.key, provider);
  }

  /** One business failing must not blank the home page. */
  async urgent(partyId: string): Promise<UrgentItem[]> {
    const results = await Promise.allSettled([...this.providers.values()].map((p) => p.urgent(partyId)));
    for (const r of results) if (r.status === 'rejected') new Logger('AccountSummary').error(r.reason);
    return results.flatMap((r) => (r.status === 'fulfilled' ? r.value : [])).sort((a, b) => a.priority - b.priority);
  }
}

/** Global in both processes so any business module can inject the registry. */
@Global()
@Module({ providers: [AccountSummaryRegistry], exports: [AccountSummaryRegistry] })
export class AccountSummaryModule {}
