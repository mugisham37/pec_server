import { ApiCreatedResponse, ApiOkResponse } from '@nestjs/swagger';
import { z } from 'zod';

/**
 * Declares what a route answers, so `pnpm gen:api` gives the web a real type:
 * `@Returns(z.object({ id: z.uuid() }))`. Money and dates travel as strings: declare them `z.string()`.
 * Put the schema next to the controller's request schemas. Documentation only, nothing is checked at run time.
 */
export const Returns = (schema: z.ZodType, status: 200 | 201 = 200) =>
  (status === 201 ? ApiCreatedResponse : ApiOkResponse)({ schema: z.toJSONSchema(schema, { target: 'openapi-3.0', unrepresentable: 'any' }) as never });

/** A keyset page of `item`. */
export const pageOf = (item: z.ZodType) => z.object({ items: z.array(item), nextCursor: z.string().nullable(), total: z.number().optional() });
