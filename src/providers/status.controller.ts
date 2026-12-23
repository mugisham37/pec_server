import { Controller, Get, UseInterceptors } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, desc, eq, gt } from 'drizzle-orm';
import { PublicCompanyInterceptor } from '../checkout/public-company.interceptor.js';
import type { Database } from '../database/database.module.js';
import { providerCalls } from '../database/schema/payments.js';
import { Public, SignedIn } from '../shared/auth/decorators.js';
import { CompanyContext } from '../shared/tenancy.js';
import { outagesOf } from './status.rules.js';

/** Flow 37: which outside services are failing right now, for the banner. Names only. */
@Controller()
export class StatusController {
  constructor(@InjectDrizzle() private readonly db: Database) {}

  private async outages() {
    const since = new Date(Date.now() - 15 * 60_000);
    const calls = await this.db
      .select({ provider: providerCalls.provider, ok: providerCalls.ok })
      .from(providerCalls)
      .where(and(eq(providerCalls.companyId, CompanyContext.require().companyId), gt(providerCalls.createdAt, since)))
      .orderBy(desc(providerCalls.id))
      .limit(200);
    return { outages: outagesOf(calls) };
  }

  @Get('status')
  @SignedIn()
  staff() {
    return this.outages();
  }

  @Get('api/public/v1/status')
  @Public()
  @UseInterceptors(PublicCompanyInterceptor)
  public_() {
    return this.outages();
  }
}
