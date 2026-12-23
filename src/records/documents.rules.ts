/** Port of the pure document rules in pec_web `data/selectors/records.ts`. */
import type { z } from 'zod';
import { addDays } from '../domain/dates.js';
import type { DocumentFolder } from '../domain/compliance.js';

export type DocFolder = z.infer<typeof DocumentFolder>;

export const FOLDER_LABEL: Record<DocFolder, string> = {
  property: 'Real estate',
  events: 'Events',
  contracts: 'Contracts',
  receipts: 'Receipts',
  invoices: 'Invoices',
  tax: 'Tax (RRA)',
  hr: 'HR',
  company: 'Company',
};
/** Department that owns a file with no linked contract or requisition. */
export const FOLDER_DEPT: Partial<Record<DocFolder, string>> = {
  property: 'real-estate',
  events: 'events',
  tax: 'finance',
  invoices: 'finance',
  hr: 'admin',
  company: 'admin',
};
export const DEFAULT_TAGS: Partial<Record<DocFolder, string>> = {
  receipts: 'receipt',
  tax: 'acknowledgement',
  contracts: 'contract',
  invoices: 'EBM',
  hr: 'HR',
};

/** Rwanda keeps tax and accounting records 10 years. */
export const RETAIN_YEARS = 10;
const RETAINED: DocFolder[] = ['tax', 'receipts', 'invoices'];
export const CONTRACT_EXPIRING_DAYS = 90;
export const RECENT_DAYS = 30;

type Retained = { folder: DocFolder; uploadedAt: string };

/** Last day the file must be kept, or undefined when it can go any time. `uploadedAt` is ISO. */
export function retainUntil(d: Retained): string | undefined {
  if (!RETAINED.includes(d.folder)) return undefined;
  return `${Number(d.uploadedAt.slice(0, 4)) + RETAIN_YEARS}${d.uploadedAt.slice(4, 10)}`;
}

/** Why a file can't be deleted, or undefined. */
export function deleteBlock(d: Retained & { locked: boolean }, asOf: string): string | undefined {
  const until = retainUntil(d);
  if (until && until > asOf) return `Kept until ${until.slice(0, 4)}: tax and accounting records are kept ${RETAIN_YEARS} years.`;
  if (d.locked) return 'Signed copies are locked. Upload a new version instead.';
  return undefined;
}

/** "Lease.pdf" -> "Lease (2).pdf" when the name is taken. */
export function uniqueName(name: string, taken: readonly string[]): string {
  if (!taken.includes(name)) return name;
  const dot = name.lastIndexOf('.');
  const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
  for (let i = 2; ; i++) if (!taken.includes(`${stem} (${i})${ext}`)) return `${stem} (${i})${ext}`;
}

export const isRecentSince = (today: string) => addDays(today, -RECENT_DAYS);
