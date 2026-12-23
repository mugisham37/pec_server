import { AsyncLocalStorage } from 'node:async_hooks';
import { eq, type AnyColumn } from 'drizzle-orm';
import { AppError } from '../../shared/errors.js';

export type AccountContext = { partyId: string; companyId: string };

const storage = new AsyncLocalStorage<AccountContext>();

/** Set around every `@AccountRoute()` handler, together with CompanyContext. */
export const AccountContext = {
  run: <T>(context: AccountContext, fn: () => T): T => storage.run(context, fn),
  get: (): AccountContext | undefined => storage.getStore(),
  require(): AccountContext {
    const context = storage.getStore();
    if (!context) throw new AppError('forbidden', 'Sign in first.');
    return context;
  },
};

/** `.where(and(partyScope(table.partyId), ...))` in every account query. Throws outside an account request. */
export const partyScope = (column: AnyColumn) => eq(column, AccountContext.require().partyId);
