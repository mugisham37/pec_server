import { z } from 'zod';
import { CONSENT_CHANNELS, PARTY_ROLES } from '../database/schema/parties.js';
import { pageQuerySchema } from '../shared/pagination.js';

const role = z.enum(PARTY_ROLES);
const name = z.string().trim().min(2).max(120);
const phone = z.string().trim().max(20);
const email = z.email().max(254);
const tin = z.string().regex(/^\d{9}$/, 'A TIN has 9 digits.');

export const partiesQuery = pageQuerySchema.extend({ q: z.string().trim().max(100).optional(), role: role.optional() });
const fields = {
  name,
  kind: z.enum(['person', 'company']),
  phone: phone.nullish(),
  email: email.nullish(),
  nationalId: z.string().trim().max(30).nullish(),
  tin: tin.nullish(),
  language: z.enum(['en', 'rw', 'fr']),
};
const contact = z.object({ name, title: z.string().trim().max(80).optional(), phone: phone.optional(), email: email.optional() });
const address = z.object({ label: z.string().trim().max(40).default('home'), line: z.string().trim().min(1).max(200), sector: z.string().max(80).optional(), district: z.string().max(80).optional(), isPrimary: z.boolean().default(false) });
const consent = z.object({ channel: z.enum(CONSENT_CHANNELS), purpose: z.string().max(40).default('marketing'), granted: z.boolean() });
const lists = { contacts: z.array(contact).max(20).optional(), addresses: z.array(address).max(10).optional(), consents: z.array(consent).max(20).optional() };

export const createPartyBody = z.object({ ...fields, kind: fields.kind.default('person'), language: fields.language.default('en'), roles: z.array(role).min(1).max(PARTY_ROLES.length), ...lists });
/** Lists, when given, replace what is stored (consents are upserted). */
export const updatePartyBody = z.object({ ...fields, ...lists }).partial();
export const roleBody = z.object({ role });
export const roleParam = role;
export const mergeBody = z.object({ survivorId: z.uuid(), duplicateId: z.uuid(), reason: z.string().trim().min(3).max(300) });
export const dataRequestBody = z.object({ kind: z.enum(['export', 'erasure']), reason: z.string().trim().min(3).max(300) });
export const dataDecisionBody = z.object({ approve: z.boolean(), note: z.string().trim().max(300).optional() });
