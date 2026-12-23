/** One entry per kind of event record: what `data` holds, where it starts, and which actions move it. */
import { z } from 'zod';

const id = z.uuid();
const text = (max = 200) => z.string().trim().min(1).max(max);
const note = z.string().trim().max(2000).optional();
const amount = z.string().regex(/^\d{1,15}$/, 'whole RWF');
const count = z.coerce.number().int().min(0).max(1_000_000);
const date = z.iso.date();

export type Kind = {
  data: z.ZodType<Record<string, unknown>>;
  status: string;
  /** action → allowed from → to. Side effects live in ops.service. */
  actions?: Record<string, { from: string[]; to: string }>;
  /** Company-wide records have no event. */
  global?: boolean;
};
const move = (from: string | string[], to: string) => ({ from: [from].flat(), to });
const kind = (data: z.ZodRawShape, status = 'active', actions?: Kind['actions'], global?: boolean): Kind => ({
  data: z.object(data) as unknown as z.ZodType<Record<string, unknown>>,
  status,
  actions: { archive: move(['active', 'open', 'draft', 'needed', 'requested', 'rejected', 'planned'], 'archived'), ...actions },
  global,
});

export const KINDS = {
  policy: kind({ bookingFee: amount.default('0'), tillFee: amount.optional(), perBuyer: count.default(0), reentry: z.boolean().default(false), transfers: z.boolean().default(true), refunds: z.boolean().default(true) }),
  tier: kind({ ticketTypeId: id, price: amount, from: date.optional(), afterSold: count.optional(), minQty: count.optional() }),
  'type-meta': kind({ ticketTypeId: id, admits: z.coerce.number().int().min(1).max(50).default(1), days: z.array(date).max(31).default([]) }),
  'access-code': kind({ code: text(40), ticketTypeIds: z.array(id).min(1).max(50), until: date.optional() }),
  zone: kind({ capacity: count, gates: z.array(text(40)).max(20).default([]) }),
  allowance: kind({ userId: id, qty: count }),
  guest: kind(
    { category: z.enum(['artist', 'media', 'sponsor', 'vip', 'staff']).default('vip'), phone: z.string().max(30).optional(), email: z.email().optional(), plusOnes: count.default(0), note },
    'requested',
    { approve: move('requested', 'approved'), reject: move('requested', 'rejected'), invite: move(['approved', 'invited'], 'invited'), accept: move(['invited', 'declined'], 'accepted'), decline: move(['invited', 'accepted'], 'declined') },
  ),
  pass: kind({ role: z.enum(['staff', 'crew', 'artist', 'media', 'vendor', 'security']), zones: z.array(id).max(30).default([]), photo: z.string().max(300_000).regex(/^data:image\/(png|jpeg|webp);base64,/).optional(), phone: z.string().max(30).optional() }, 'active', { revoke: move('active', 'revoked'), restore: move('revoked', 'active') }),
  artist: kind({ role: text(80).default('Performer'), deposit: amount.default('0'), rider: note, travel: note, templateId: id.optional(), signedName: z.string().optional(), signedAt: z.string().optional() }, 'draft', {
    offer: move(['draft', 'declined'], 'offered'),
    sign: move('offered', 'signed'),
    decline: move('offered', 'declined'),
    'pay-deposit': move('signed', 'signed'),
    pay: move(['signed', 'performed'], 'paid'),
    perform: move('signed', 'performed'),
  }),
  partner: kind({ basis: z.enum(['revenue', 'profit']), sharePercent: z.coerce.number().min(0).max(100), flat: amount.default('0'), templateId: id.optional(), signedName: z.string().optional(), signedAt: z.string().optional() }, 'draft', {
    offer: move(['draft', 'declined'], 'offered'),
    sign: move('offered', 'signed'),
    decline: move('offered', 'declined'),
    settle: move(['draft', 'offered', 'signed'], 'signed'),
  }),
  settlement: kind({ lines: z.array(z.object({ label: z.string(), amount: z.string() })), query: note }, 'awaiting-approval', {
    approve: move(['awaiting-approval', 'queried'], 'approved'),
    query: move('awaiting-approval', 'queried'),
    pay: move('approved', 'paying'),
  }),
  sponsor: kind({ package: text(80), customerEmail: z.email().optional(), invoiceRef: z.string().optional(), received: z.boolean().optional() }, 'active', { invoice: move('active', 'invoiced') }),
  vendor: kind({ package: text(80).default('Stall'), customerEmail: z.email().optional(), power: note, space: note, invoiceRef: z.string().optional(), received: z.boolean().optional() }, 'active', { invoice: move('active', 'invoiced') }),
  booth: kind({ number: text(20), size: note, power: note, vendorId: id.optional() }),
  deliverable: kind({ parentId: id, note }, 'open', { complete: move('open', 'done'), reopen: move('done', 'open') }),
  shift: kind({ role: text(80), userId: id.optional(), phone: z.string().max(30).optional(), casual: z.boolean().default(false) }, 'planned', {
    'check-in': move('planned', 'on-duty'),
    'check-out': move('on-duty', 'done'),
    'no-show': move('planned', 'no-show'),
    pay: move(['on-duty', 'done'], 'paid'),
  }),
  cue: kind({ owner: text(80).optional(), note }, 'planned', { start: move('planned', 'running'), finish: move(['planned', 'running'], 'done') }),
  equipment: kind({ supplier: text(120).optional(), qty: count.default(1), damage: note }, 'planned', {
    deliver: move('planned', 'delivered'),
    return: move('delivered', 'returned'),
    damaged: move(['delivered', 'returned'], 'damaged'),
  }),
  permit: kind({ authority: text(120), documentName: z.string().max(200).optional(), number: z.string().max(80).optional() }, 'needed', {
    apply: move(['needed', 'refused'], 'applied'),
    grant: move(['needed', 'applied'], 'granted'),
    refuse: move('applied', 'refused'),
  }),
  incident: kind({ category: z.enum(['security', 'medical', 'lost-found', 'safety', 'other']), severity: z.enum(['low', 'medium', 'high']).default('low'), place: z.string().max(80).optional(), note }, 'open', { resolve: move('open', 'resolved'), reopen: move('resolved', 'open') }),
  series: kind({ eventIds: z.array(id).max(100).default([]), cadence: z.enum(['weekly', 'monthly', 'yearly', 'multi-day']) }, 'active', { 'add-event': move('active', 'active') }, true),
  agent: kind({ commissionPercent: z.coerce.number().min(0).max(50), float: amount.default('0'), phone: z.string().max(30).optional() }, 'active', { 'top-up': move('active', 'active'), settle: move('active', 'active'), suspend: move('active', 'suspended'), resume: move('suspended', 'active') }, true),
  allocation: kind({ agentId: id, ticketTypeId: id, qty: count, sold: count.default(0) }, 'active', { sell: move('active', 'active'), close: move('active', 'closed') }),
  cashup: kind({ userId: id, day: date, expected: amount, counted: amount, variance: z.string(), note }, 'submitted', { 'sign-off': move('submitted', 'signed-off') }),
  notify: kind({ phone: z.string(), ticketTypeId: id.optional() }, 'waiting', { cancel: move(['waiting', 'told'], 'cancelled') }),
  choice: kind({ orderRef: z.string() }, 'asked', { keep: move('asked', 'keep'), refund: move('asked', 'refunded') }),
  survey: kind({ orderRef: z.string(), score: z.number().optional(), comment: note }, 'sent'),
  /** Corporate or block booking: capacity is held from the quote until the named tickets are issued. */
  booking: kind({ ticketTypeId: id, qty: z.coerce.number().int().min(1).max(5000), email: z.email().optional(), phone: z.string().max(30).optional(), invoiceRef: z.string().optional(), orderRef: z.string().optional() }, 'draft', {
    quote: move(['draft', 'quoted'], 'quoted'),
    invoice: move(['draft', 'quoted'], 'invoiced'),
    issue: move('invoiced', 'issued'),
    cancel: move(['draft', 'quoted', 'invoiced'], 'cancelled'),
  }),
  request: kind({ ticketId: id, type: z.enum(['transfer', 'name-change', 'upgrade', 'exchange', 'refund']), reason: note, toName: z.string().optional(), toPhone: z.string().optional(), ticketTypeId: id.optional(), paymentId: z.string().optional() }, 'pending', {
    approve: move('pending', 'done'),
    reject: move(['pending', 'awaiting-payment'], 'rejected'),
  }),
} satisfies Record<string, Kind>;

export type KindName = keyof typeof KINDS;
export const KIND_NAMES = Object.keys(KINDS) as [KindName, ...KindName[]];
/** Made only by the system or a buyer, never typed in by staff. */
export const SYSTEM_KINDS: KindName[] = ['settlement', 'cashup', 'choice', 'survey', 'request', 'notify'];

export const listQuery = z.object({ kind: z.enum(KIND_NAMES), event: z.string().max(120).optional() });
const when = z.iso.datetime({ offset: true, local: true }).transform((s) => new Date(/[Z+]|-\d\d:\d\d$/.test(s) ? s : `${s}+02:00`));
export const recordBody = z.object({
  kind: z.enum(KIND_NAMES),
  event: z.string().max(120).optional(),
  title: text(200),
  amount: amount.optional(),
  startsAt: when.optional(),
  endsAt: when.optional(),
  /** Names an outside person or company: find-or-create a party. */
  party: z.object({ name: text(120), phone: z.string().max(30).optional(), email: z.email().optional() }).optional(),
  data: z.record(z.string(), z.unknown()).default({}),
});
export const patchBody = recordBody.omit({ kind: true, event: true, party: true }).partial();
export const actionBody = z.object({
  amount: amount.optional(),
  method: z.enum(['momo', 'airtel', 'cash', 'bank']).optional(),
  phone: z.string().max(30).optional(),
  accountId: id.optional(),
  qty: z.number().int().min(1).max(500).optional(),
  buyerName: z.string().max(120).optional(),
  reason: z.string().max(500).optional(),
  name: z.string().max(120).optional(),
  /** Named list for a booking: name, phone, email per line. */
  csv: z.string().max(200_000).optional(),
});
export type ActionInput = z.output<typeof actionBody>;

export const gateBody = z.object({ code: z.string().trim().min(4).max(200), gate: text(40), deviceId: text(80), dir: z.enum(['in', 'out']).default('in') });
export const ticketActionBody = z.object({ name: z.string().trim().max(120).optional(), phone: z.string().trim().max(30).optional(), ticketTypeId: id.optional(), exchangeTo: id.optional(), reason: z.string().trim().max(500).optional() });
export const cashupBody = z.object({ counted: amount, note });
export const notifyBody = z.object({ phone: z.string().trim().min(9).max(30), ticketTypeId: id.optional() });
export const answerBody = z.object({ answer: z.enum(['accept', 'decline', 'keep', 'refund']).optional(), score: z.number().int().min(0).max(10).optional(), comment: z.string().trim().max(1000).optional() });
export const agentSaleBody = z.object({ buyerName: z.string().trim().min(1).max(120), phone: z.string().trim().min(9).max(30), qty: z.coerce.number().int().min(1).max(500).default(1) });
export const actionParam = z.string().max(20);
export const codeParam = z.string().max(80);
