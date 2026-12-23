import { z } from 'zod';

/* Responses (OpenAPI only). */
export const rentRollView = z.object({ items: z.array(z.object({ period: z.string(), expected: z.number(), leases: z.number() })) });
export const breakEvenView = z.object({
  items: z.array(z.object({ slug: z.string(), name: z.string(), startsAt: z.string(), cost: z.number(), revenue: z.number(), sold: z.number(), gap: z.number(), ticketsNeeded: z.number().nullable(), averagePrice: z.number() })),
});
export const reorderView = z.object({
  items: z.array(z.object({ sku: z.string(), name: z.string(), location: z.string(), available: z.number(), reorderPoint: z.number(), soldLast30: z.number(), reorderOn: z.string().nullable() })),
});
