import type { ApprovalRule, ApprovalSubject } from '../domain/operations.js';
import type { RoleSlug } from '../domain/people.js';
import { APPROVAL_LIMITS, REFUND_THRESHOLD, STOCK_WRITE_OFF_THRESHOLD } from '../domain/rules.js';

const rule = (subject: ApprovalSubject, order: number, name: string, conditions: ApprovalRule['conditions'], steps: RoleSlug[], extra: Partial<ApprovalRule> = {}): ApprovalRule => ({
  id: `rule-${subject}-${order}`,
  subject,
  order,
  name,
  enabled: true,
  fallback: false,
  conditions,
  steps,
  reminderHours: 24,
  escalateHours: 48,
  escalateTo: 'ceo',
  requireRejectComment: true,
  quotesAbove: null,
  ...extra,
});
const fallback = (subject: ApprovalSubject, steps: RoleSlug[] = ['department-manager'], extra: Partial<ApprovalRule> = {}) =>
  rule(subject, 99, 'Everything else (fallback)', [], steps, { fallback: true, ...extra });
const over = (value: number): ApprovalRule['conditions'] => [{ field: 'amount', op: 'gt', value }];

/** First published rules of a new company: the ladder manager ≤ 2M → finance ≤ 5M → CEO. */
export function defaultApprovalRules(): ApprovalRule[] {
  const limit = APPROVAL_LIMITS['finance-manager']!;
  const ladder: RoleSlug[] = ['department-manager', 'finance-manager', 'ceo'];
  const quotes = { quotesAbove: 1_000_000 };
  return [
    rule('requisition', 0, 'Small spend, any department', [{ field: 'amount', op: 'lte', value: 100_000 }], ['department-manager'], quotes),
    rule('requisition', 1, 'Large spend – needs CEO', over(limit), ladder, quotes),
    fallback('requisition', undefined, quotes),
    rule('payout', 0, 'Large payouts – needs CEO', over(limit), ladder),
    fallback('payout'),
    fallback('purchase-order'),
    rule('refund', 0, `Refunds above ${REFUND_THRESHOLD.toLocaleString('en-US')}`, over(REFUND_THRESHOLD), ['department-manager']),
    fallback('refund'),
    rule('stock-write-off', 0, `Write-offs above ${STOCK_WRITE_OFF_THRESHOLD.toLocaleString('en-US')}`, over(STOCK_WRITE_OFF_THRESHOLD), ['department-manager']),
    fallback('stock-write-off'),
    fallback('price-change'),
    fallback('bill'),
    fallback('contract'),
    fallback('tax-return', ['finance-manager']),
  ];
}

export const APPROVAL_PRESET_LIMIT = 1_000_000;

/** Spending-request rules of a first-run preset. */
export function approvalPresetRules(preset: 'simple' | 'managers'): ApprovalRule[] {
  const extra = { quotesAbove: APPROVAL_PRESET_LIMIT };
  const big: RoleSlug[] = preset === 'simple' ? ['ceo'] : ['department-manager', 'ceo'];
  const name = preset === 'simple' ? 'Over 1,000,000 – CEO approves' : 'Over 1,000,000 – manager, then CEO';
  return [
    rule('requisition', 0, name, over(APPROVAL_PRESET_LIMIT), big, extra),
    rule('requisition', 99, 'Everything else – department manager', [], ['department-manager'], { fallback: true, ...extra }),
  ];
}
