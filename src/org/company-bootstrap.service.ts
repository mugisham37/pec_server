import { Injectable } from '@nestjs/common';
import type { Tx } from '../database/database.module.js';
import { approvalRules, approvalRuleVersions, departments, numberFormats, roles, setupState, taxRateVersions } from '../database/schema/index.js';
import { defaultTemplateRows } from '../comms/comms.rules.js';
import { messageTemplates } from '../database/schema/comms.js';
import { DepartmentId } from '../domain/common.js';
import { TAX_RATES_2026 } from '../domain/payroll.js';
import { ROLE_LABELS, RoleSlug } from '../domain/people.js';
import { approvalLimit } from '../domain/rules.js';
import { DEFAULT_NUMBER_FORMATS } from '../domain/settings.js';
import { Clock } from '../shared/clock.js';
import { defaultApprovalRules } from './approval-defaults.js';

const DEPARTMENTS: Record<DepartmentId, { name: string; code: string; colour: string }> = {
  'real-estate': { name: 'Real estate', code: 'RE', colour: 'chart-1' },
  events: { name: 'Events & ticketing', code: 'EV', colour: 'chart-2' },
  ecommerce: { name: 'E-commerce', code: 'EC', colour: 'chart-3' },
  finance: { name: 'Finance', code: 'FIN', colour: 'chart-4' },
  admin: { name: 'Administration', code: 'ADM', colour: 'chart-5' },
};

const ROLE_DESCRIPTIONS: Record<RoleSlug, string> = {
  ceo: 'Sees everything and gives final approval on any amount.',
  'system-admin': 'Manages people, roles and settings. No money actions.',
  'finance-manager': 'Runs finance and approves up to 5,000,000 RWF.',
  accountant: "Records and prepares finance work. Can't approve.",
  'department-manager': 'Runs one department and approves its spending up to 2,000,000 RWF.',
  'department-staff': 'Works in one department and raises their own requisitions.',
  'door-staff': 'Checks in and sells tickets at events.',
  auditor: 'Reads everything until their access end date.',
};

@Injectable()
export class CompanyBootstrapService {
  constructor(private readonly clock: Clock) {}

  /**
   * Defaults of a new company, inside the creating transaction. `publisherId` (an existing user of
   * the company) is recorded as the publisher of the first approval rules.
   * The role matrix is the domain default: `roles.grants` only holds changed cells.
   */
  async provision(tx: Tx, companyId: string, publisherId: string, createdBy = publisherId) {
    const own = { companyId, createdBy };
    await tx.insert(departments).values(DepartmentId.options.map((key) => ({ ...own, key, ...DEPARTMENTS[key] })));
    await tx.insert(roles).values(
      RoleSlug.options.map((slug) => {
        const limit = approvalLimit(slug);
        return { ...own, slug, name: ROLE_LABELS[slug], description: ROLE_DESCRIPTIONS[slug], approvalLimit: limit === null ? null : BigInt(limit ?? 0) };
      }),
    );
    await tx.insert(numberFormats).values(DEFAULT_NUMBER_FORMATS.map(({ id: _id, next: _next, ...f }) => ({ ...own, ...f })));

    const { id: _id, effectiveFrom, note, createdAt: _createdAt, createdBy: _by, ...rates } = TAX_RATES_2026;
    await tx.insert(taxRateVersions).values({ ...own, effectiveFrom, note, rates });

    const rules = defaultApprovalRules();
    await tx.insert(approvalRules).values(rules.map(({ id: _id, quotesAbove, ...r }) => ({ ...own, ...r, quotesAbove: quotesAbove === null ? null : BigInt(quotesAbove) })));
    await tx.insert(approvalRuleVersions).values(
      [...new Set(rules.map((r) => r.subject))].map((subject) => ({
        ...own,
        subject,
        ruleVersion: 1,
        publishedAt: this.clock.now(),
        publishedById: publisherId,
        note: 'First rules, matching the default approval limits.',
        changes: ['Published the first rules'],
        rules: rules.filter((r) => r.subject === subject),
      })),
    );
    await tx.insert(setupState).values(own);
    await tx.insert(messageTemplates).values(defaultTemplateRows().map((t) => ({ ...own, ...t })));
  }
}
