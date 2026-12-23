import { z } from 'zod';
import { DepartmentId } from '../domain/common.js';

export const METRICS = {
  'real-estate': ['occupancy', 'collection_rate', 'rent_roll', 'arrears'],
  events: ['tickets_sold', 'event_revenue'],
  ecommerce: ['orders', 'average_order_value', 'gross_margin', 'stock_value', 'stock_cover_days'],
} as const;

export const kpiQuery = z.object({
  business: DepartmentId.extract(['real-estate', 'events', 'ecommerce']),
  metric: z.string().max(60).optional(),
  from: z.iso.date(),
  to: z.iso.date(),
});

/** Percentage with one decimal; nothing to divide by is 0. */
export const percent = (part: number, whole: number) => (whole ? Math.round((part / whole) * 1000) / 10 : 0);

export const COVER_WINDOW_DAYS = 30;
/** Days the stock lasts at the recent selling rate; null when nothing sold (no rate to divide by). */
export const stockCoverDays = (onHand: number, soldInWindow: number) =>
  soldInWindow > 0 ? Math.round((onHand / (soldInWindow / COVER_WINDOW_DAYS)) * 10) / 10 : null;
