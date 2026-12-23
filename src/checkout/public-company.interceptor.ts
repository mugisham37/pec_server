import { Injectable, type CallHandler, type ExecutionContext, type NestInterceptor } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, eq } from 'drizzle-orm';
import { from, Observable, switchMap } from 'rxjs';
import type { Database } from '../database/database.module.js';
import { companies } from '../database/schema/common.js';
import { AppError } from '../shared/errors.js';
import { CompanyContext } from '../shared/tenancy.js';

/** Anonymous requests name the company in `x-company` (slug); without it, the only active company. */
@Injectable()
export class PublicCompanyInterceptor implements NestInterceptor {
  constructor(@InjectDrizzle() private readonly db: Database) {}

  private async companyId(slug: string | undefined) {
    const rows = await this.db
      .select({ id: companies.id })
      .from(companies)
      .where(and(eq(companies.status, 'active'), slug ? eq(companies.slug, slug) : undefined))
      .limit(2);
    if (rows.length !== 1) throw new AppError('invalid', 'Unknown company.');
    return rows[0]!.id;
  }

  intercept(context: ExecutionContext, next: CallHandler) {
    const slug = context.switchToHttp().getRequest().headers['x-company'];
    return from(this.companyId(typeof slug === 'string' ? slug : undefined)).pipe(
      switchMap(
        (companyId) =>
          new Observable((subscriber) => CompanyContext.run({ companyId }, () => next.handle().subscribe(subscriber))),
      ),
    );
  }
}
