/** Module chips and CSV of the audit log (port of pec_web `data/selectors/audit.ts`). */
import type { Module } from '../domain/permissions.js';

export const AUDIT_EXPORT_MAX = 5_000;
export const RETENTION_YEARS = 10;
export const SECURITY_ACTIONS = ['login', 'sign-in-failed', 'permission-change'] as const;

const GROUP_OF: Record<Module, string> = {
  'real-estate': 'real-estate',
  events: 'events',
  ecommerce: 'ecommerce',
  transactions: 'finance',
  invoices: 'finance',
  accounts: 'finance',
  budgets: 'finance',
  reconciliation: 'finance',
  reports: 'finance',
  requisitions: 'operations',
  approvals: 'operations',
  taxes: 'tax',
  'settings.taxes': 'tax',
  contracts: 'admin',
  documents: 'admin',
  notifications: 'admin',
  'audit-log': 'security',
  users: 'people',
  parties: 'people',
  settings: 'settings',
  'settings.company': 'settings',
};
export const modulesOfGroup = (group: string) => Object.entries(GROUP_OF).flatMap(([m, g]) => (g === group ? [m] : []));

export const maskIp = (ip: string | null) => ip?.replace(/^(\d+\.\d+)\.\d+\.\d+$/, '$1.xx.xx') ?? null;

/** One CSV cell; formula-like text is neutralised (spreadsheet injection). */
export function csvCell(v: string | number | null | undefined): string {
  if (v === null || v === undefined) return '';
  let s = String(v);
  if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
