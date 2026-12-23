import { z } from 'zod';
import { pageQuerySchema } from '../shared/pagination.js';

const id = z.uuid();
const note = z.string().trim().max(500).optional();
const lines = z.array(z.object({ variantId: id, qty: z.number().int().positive().max(1_000_000) })).min(1).max(200);

export const refParam = z.string().max(60);
export const pageQuery = pageQuerySchema.extend({ limit: z.coerce.number().int().min(1).max(500).default(100) });
export const levelsQuery = pageQuery.extend({ locationId: id.optional(), variantId: id.optional() });
export const reorderBody = z.object({ variantId: id, locationId: id, reorderPoint: z.number().int().min(0).nullable(), reorderQty: z.number().int().positive().nullable() });
export const transferBody = z.object({ fromId: id, toId: id, note, lines }).refine((v) => v.fromId !== v.toId, { message: 'Choose two different locations', path: ['toId'] });
export const receiveTransferBody = z.object({ lines: z.array(z.object({ variantId: id, received: z.number().int().min(0) })).max(200).default([]) });
export const countBody = z.object({ locationId: id, variantIds: z.array(id).max(500).optional(), note });
export const countedBody = z.object({ lines: z.array(z.object({ variantId: id, counted: z.number().int().min(0).max(1_000_000) })).min(1).max(500) });
export const expiryQuery = pageQuery.extend({ before: z.iso.date().optional(), variantId: id.optional() });
export const serialQuery = pageQuery.extend({ variantId: id.optional(), serial: z.string().max(80).optional() });
