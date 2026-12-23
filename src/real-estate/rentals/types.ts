import type { z } from 'zod';
import type { Tx } from '../../database/database.module.js';
import type { SessionUser } from '../../shared/auth/session-user.js';
import type { add, Rec } from './records.js';

export type Values = Omit<Parameters<typeof add>[3], 'status'> & { status?: string };
export type Ctx = { tx: Tx; user: SessionUser; rec: Rec; body: any };

export type Action = {
  schema?: z.ZodType;
  /** Allowed current statuses; any when absent. */
  from?: string[];
  /** A money decision: Finance's right to transactions, not the property team's edit right. */
  finance?: boolean;
  to?: string;
  /** Network work, before the transaction opens. */
  pre?: (body: any) => Promise<unknown>;
  run?: (c: Ctx) => Promise<Values | void>;
};

export type Register = {
  prefix: string;
  /** First status. */
  status: string;
  schema: z.ZodType;
  /** Checks, side effects and the columns to set; the body is stored in `data` as is. */
  create?: (c: { tx: Tx; user: SessionUser; body: any }) => Promise<Values | void>;
  actions?: Record<string, Action>;
};
