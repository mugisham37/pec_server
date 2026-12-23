import { AsyncLocalStorage } from 'node:async_hooks';
import { AppError } from './errors.js';

export type CompanyContext = { companyId: string; userId?: string };

const storage = new AsyncLocalStorage<CompanyContext>();

/** Set by the auth layer (A2) around each request, and by workers around each job. */
export const CompanyContext = {
  run: <T>(context: CompanyContext, fn: () => T): T => storage.run(context, fn),
  get: (): CompanyContext | undefined => storage.getStore(),
  require(): CompanyContext {
    const context = storage.getStore();
    if (!context) throw new AppError('forbidden', 'No company in this session.');
    return context;
  },
};
