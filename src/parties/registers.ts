import { eq } from 'drizzle-orm';
import type { Tx } from '../database/database.module.js';
import { suppliers } from '../database/schema/ecommerce.js';
import type { parties } from '../database/schema/parties.js';
import { customers } from '../database/schema/ecommerce.js';
import { landlords, tenants } from '../database/schema/real-estate.js';
import { decrypt } from '../shared/auth/secrets.js';

/**
 * The old registers (tenants, customers, landlords, suppliers) repeat name, contacts and TIN: keep them in step
 * whenever a party changes. They have no edit endpoints of their own, so this one direction is the whole sync.
 */
export async function toRegisters(tx: Tx, key: string, p: typeof parties.$inferSelect) {
  const phone = p.phoneEnc ? decrypt(key, p.phoneEnc) : null;
  const email = p.emailEnc ? decrypt(key, p.emailEnc) : null;
  const own = { name: p.name, tin: p.tin, email, phoneEnc: p.phoneEnc, phoneBidx: p.phoneBidx };
  await tx.update(tenants).set(own).where(eq(tenants.partyId, p.id));
  await tx.update(customers).set(own).where(eq(customers.partyId, p.id));
  const contact = { ...(phone && { phone }), ...(email && { email }) };
  await tx.update(landlords).set({ name: p.name, tin: p.tin, contact }).where(eq(landlords.partyId, p.id));
  // A supplier's TIN is required and unique: only ever replace it with another one.
  await tx.update(suppliers).set({ name: p.name, contact, ...(p.tin && { tin: p.tin }) }).where(eq(suppliers.partyId, p.id));
}
