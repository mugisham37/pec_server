import { z } from 'zod';
import { LOCATION_KINDS } from '../database/schema/locations.js';

const id = z.uuid();
const name = z.string().trim().min(1).max(120);
const attrs = z.record(z.string().max(40), z.union([z.string().max(200), z.number(), z.boolean()]));

export const idParam = id;
export const treeQuery = z.object({ rootId: id.optional(), archived: z.stringbool().optional() });
export const createBody = z.object({
  parentId: id.nullable().optional(),
  kind: z.enum(LOCATION_KINDS),
  name,
  code: z.string().trim().max(40).optional(),
  capacity: z.number().int().min(0).optional(),
  attrs: attrs.optional(),
  sort: z.number().int().optional(),
});
export const updateBody = createBody.omit({ parentId: true, kind: true }).partial();
export const moveBody = z.object({ parentId: id.nullable(), sort: z.number().int().optional() });

const seat = z.object({ label: z.string().trim().min(1).max(20), accessible: z.boolean().default(false), priceZone: z.string().max(60).optional() });
export const seatMapBody = z.object({
  sections: z
    .array(
      z.object({
        name,
        priceZone: z.string().max(60).optional(),
        rows: z.array(z.object({ name, seats: z.array(seat).min(1).max(200) })).min(1).max(200),
      }),
    )
    .max(100),
});
