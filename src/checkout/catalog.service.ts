import { Injectable } from '@nestjs/common';
import { and, asc, eq, gt, ilike, inArray, isNull, or, sql } from 'drizzle-orm';
import type { z } from 'zod';
import type { Tx } from '../database/database.module.js';
import { TxService } from '../database/tx.service.js';
import { products, variants } from '../database/schema/ecommerce.js';
import { events, venues } from '../database/schema/events.js';
import { StockRepository } from '../ecommerce/stock.repository.js';
import { EventsRepository, type EventRow } from '../events/events.repository.js';
import { summary } from '../events/events.rules.js';
import { admitsOf, policyOf, priceNow, unlocked } from '../events/ops/policy.js';
import { seatsOf } from '../locations/locations.service.js';
import { Clock } from '../shared/clock.js';
import { AppError } from '../shared/errors.js';
import { offsetOf, toPage } from '../shared/pagination.js';
import { like } from '../real-estate/keyset.js';
import type * as s from './checkout.schemas.js';
import { CheckoutService } from './checkout.service.js';
import { unitPrice } from './pricing.js';
import { SellingService } from './selling.service.js';

const PUBLISHED = ['on-sale', 'postponed'] as const;

/** What anyone may see: no cost, no exact stock beyond a low count, no people. */
@Injectable()
export class CatalogService {
  constructor(
    private readonly tx: TxService,
    private readonly clock: Clock,
    private readonly stock: StockRepository,
    private readonly eventsRepo: EventsRepository,
    private readonly selling: SellingService,
    private readonly checkout: CheckoutService,
  ) {}

  categories() {
    return this.tx.withTx(async (tx) => ({
      items: await tx.select({ category: products.category, products: sql<number>`count(*)`.mapWith(Number) }).from(products).where(eq(products.status, 'active')).groupBy(products.category),
    }));
  }

  private async views(tx: Tx, rows: (typeof products.$inferSelect)[]) {
    const all = rows.length ? await tx.select().from(variants).where(inArray(variants.productId, rows.map((p) => p.id))) : [];
    const free = await this.stock.free(tx, all.map((v) => v.id));
    const lists = await this.selling.lists(tx);
    const now = this.clock.now();
    return rows.map((p) => ({
      slug: p.slug,
      name: p.name,
      category: p.category,
      image: p.image,
      variants: all
        .filter((v) => v.productId === p.id)
        .map((v) => {
          const left = p.allowNegativeStock ? Infinity : (free.get(v.id) ?? 0);
          return {
            id: v.id,
            options: v.options,
            price: unitPrice(v.price ?? p.price, { type: 'variant', id: v.id, qty: 1 }, lists, now),
            inStock: left > 0,
            lowStock: left > 0 && left <= 5 ? left : undefined,
          };
        }),
    }));
  }

  products(q: z.output<typeof s.catalogQuery>) {
    return this.tx.withTx(async (tx) => {
      const offset = offsetOf(q.cursor);
      const rows = await tx
        .select()
        .from(products)
        .where(and(eq(products.status, 'active'), sql`${products.channels} ? 'web'`, q.category ? sql`${products.category}::text = ${q.category}` : undefined, q.q ? or(ilike(products.name, like(q.q)), ilike(products.sku, like(q.q))) : undefined))
        .orderBy(asc(products.name), asc(products.id))
        .limit(q.limit + 1)
        .offset(offset);
      const page = toPage(rows, q.limit, () => offset + q.limit);
      return { nextCursor: page.nextCursor, items: await this.views(tx, page.items) };
    });
  }

  product(slug: string) {
    return this.tx.withTx(async (tx) => {
      const [p] = await tx.select().from(products).where(and(eq(products.slug, slug), eq(products.status, 'active')));
      if (!p) throw new AppError('not-found', 'Product not found.');
      return (await this.views(tx, [p]))[0];
    });
  }

  private card(e: EventRow) {
    return { slug: e.slug, name: e.name, type: e.type, description: e.description, venue: e.venue, startsAt: e.startsAt, endsAt: e.endsAt, poster: e.poster, status: e.status, waitingRoom: !!e.waitingRoomSize };
  }

  events() {
    return this.tx.withTx(async (tx) => {
      const rows = await tx
        .select()
        .from(events)
        .where(and(inArray(events.status, [...PUBLISHED]), isNull(events.deletedAt), gt(events.endsAt, this.clock.now())))
        .orderBy(asc(events.startsAt))
        .limit(100);
      return { items: rows.map((e) => this.card(e)) };
    });
  }

  private async published(tx: Tx, slug: string) {
    const [e] = await tx.select().from(events).where(and(eq(events.slug, slug), inArray(events.status, [...PUBLISHED]), isNull(events.deletedAt)));
    if (!e) throw new AppError('not-found', 'Event not found.');
    return e;
  }

  private async availability(tx: Tx, ev: EventRow, accessCode?: string) {
    const snapshot = await this.eventsRepo.snapshot(tx, [ev.id]);
    const held = await tx.execute(sql`select ticket_type_id as id, sum(qty)::int as qty from commerce.holds where event_id = ${ev.id} and status = 'active' and expires_at > ${this.clock.now().toISOString()} group by 1`);
    const holding = new Map((held as unknown as { rows: { id: string; qty: number }[] }).rows.map((r) => [r.id, r.qty]));
    const lists = await this.selling.lists(tx);
    const today = this.clock.today();
    const open = await unlocked(tx, ev.id, accessCode, today);
    const { bookingFee } = await policyOf(tx, ev.id);
    const shown = summary(ev, snapshot).byType.filter((b) => !(b.ticketType as { inviteOnly?: boolean }).inviteOnly || open.has(b.ticketType.id));
    return Promise.all(shown.map(async (b) => {
        const t = b.ticketType as (typeof snapshot.types)[number] & { id: string; name: string; price: bigint; perks: string | null; description: string | null; maxPerOrder: number | null; paused: boolean; salesStart: string; salesEnd: string };
        const left = Math.max(0, b.left - (holding.get(t.id) ?? 0));
        const onSale = ev.status === 'on-sale' && !t.paused && today >= t.salesStart && today <= t.salesEnd && left > 0;
        return { id: t.id, name: t.name, price: unitPrice(await priceNow(tx, t, 1, today), { type: 'ticket-type', id: t.id, qty: 1 }, lists, this.clock.now()), fee: bookingFee, admits: await admitsOf(tx, t.id), perks: t.perks, description: t.description, maxPerOrder: t.maxPerOrder, onSale, soldOut: left === 0, lowStock: left > 0 && left <= 20 ? left : undefined };
    }));
  }

  event(slug: string, accessCode?: string) {
    return this.tx.withTx(async (tx) => {
      const ev = await this.published(tx, slug);
      return { ...this.card(ev), ticketTypes: await this.availability(tx, ev, accessCode) };
    });
  }

  tickets(slug: string) {
    return this.tx.withTx(async (tx) => ({ items: await this.availability(tx, await this.published(tx, slug)) }));
  }

  seats(slug: string) {
    return this.tx.withTx(async (tx) => {
      const ev = await this.published(tx, slug);
      const [venue] = ev.venueId ? await tx.select().from(venues).where(eq(venues.id, ev.venueId)) : [];
      const taken = await this.checkout.takenSeats(tx, ev.id);
      const seats = venue?.locationId ? await seatsOf(tx, venue.locationId) : [];
      return { seats: seats.map((x) => ({ ...x, available: !taken.has(x.id) })) };
    });
  }

  /** For the waiting room: the event and its room size (null = walk straight in). */
  queueOf(slug: string) {
    return this.tx.withTx(async (tx) => {
      const ev = await this.published(tx, slug);
      return { id: ev.id, size: ev.waitingRoomSize };
    });
  }
}
