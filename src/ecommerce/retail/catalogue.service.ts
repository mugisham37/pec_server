import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Tx } from '../../database/database.module.js';
import { TxService } from '../../database/tx.service.js';
import { products, variants } from '../../database/schema/ecommerce.js';
import { reviews, shopCategories } from '../../database/schema/shop.js';
import type { SessionUser } from '../../shared/auth/session-user.js';
import { AppError } from '../../shared/errors.js';
import { StorageService } from '../../shared/storage/storage.service.js';
import { allow, found, tenant } from '../access.js';
import { parse, type Section } from './kit.js';
import { paged } from './page.js';
import { matrix } from './rules.js';
import { RetailSupport } from './support.js';

const slugify = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'item';
const csv = (s: string) => s.split(/[,\n]/).map((x) => x.trim()).filter(Boolean);

/** Catalogue depth and reviews (plan §6.3). */
@Injectable()
export class CatalogueService {
  constructor(
    private readonly tx: TxService,
    private readonly storage: StorageService,
    private readonly support: RetailSupport,
  ) {}

  private async product(tx: Tx, sku: string) {
    return found((await tx.select().from(products).where(eq(products.sku, sku)).for('update'))[0], `Product ${sku}`);
  }

  /** Stored keys become short-lived links; https URLs pass through. */
  images(keys: string[]) {
    return Promise.all(keys.map((k) => (/^(https?:)?\/\//.test(k) || k.startsWith('/') ? k : this.storage.presignDownload(k))));
  }

  readonly categories: Section = {
    list: () =>
      this.tx.withTx(async (tx) => {
        const rows = await tx.select().from(shopCategories).orderBy(asc(shopCategories.name));
        return rows.map((c) => ({ ...c, parent: rows.find((p) => p.id === c.parentId)?.name, actions: ['remove'] }));
      }),
    create: (user, body) => {
      allow(user, 'create');
      const input = parse(z.object({ name: z.string().trim().min(2).max(80), parent: z.string().max(80).optional() }), body);
      return this.tx.withTx(async (tx) => {
        const parent = input.parent ? found((await tx.select().from(shopCategories).where(sql`lower(${shopCategories.name}) = lower(${input.parent})`))[0], `Category ${input.parent}`) : undefined;
        const [row] = await tx.insert(shopCategories).values({ ...tenant(), name: input.name, slug: slugify(input.name), parentId: parent?.id }).returning();
        await this.support.audit('category', row!, row!.name, `Category ${row!.name}`, 'create');
        return row;
      });
    },
    verbs: {
      remove: (user, id) => {
        allow(user);
        return this.tx.withTx(async (tx) => {
          const [used] = await tx.select({ id: shopCategories.id }).from(shopCategories).where(eq(shopCategories.parentId, id)).limit(1);
          const [has] = await tx.select({ id: products.id }).from(products).where(eq(products.categoryId, id)).limit(1);
          if (used || has) throw new AppError('conflict', 'Move its products and sub-categories first.');
          await tx.delete(shopCategories).where(eq(shopCategories.id, id));
        });
      },
    },
  };

  /** Catalogue details of every product; `details` edits them. */
  readonly details: Section = {
    list: (_u, q) =>
      this.tx.withTx((tx) =>
        paged(
          tx,
          sql`select p.sku as id, p.sku, p.name, p.brand, coalesce(c.name, p.category::text) as category, jsonb_array_length(p.images) as images,
                (select string_agg(x, ', ') from jsonb_array_elements_text(p.channels) x) as channels, p.status
              from ecommerce.products p left join commerce.shop_categories c on c.id = p.category_id where p.company_id = ${tenant().companyId}`,
          q,
          { sorts: ['name', 'sku', 'status'], fallback: 'name', search: ['name', 'sku', 'brand', 'category'], status: true },
        ),
      ),
    verbs: {
      /** Only the fields sent are changed. */
      details: (user, sku, body) => this.saveDetails(user, sku, body),
      /** "Size: S, M; Colour: Red, Blue" → the missing combinations become variants. */
      variants: (user, sku, body) => this.generate(user, sku, body),
      barcode: (user, sku, body) => {
        allow(user);
        const input = parse(z.object({ variantSku: z.string(), barcode: z.string().trim().min(4).max(32) }), body);
        return this.tx.withTx(async (tx) => {
          const p = await this.product(tx, sku);
          const [row] = await tx.update(variants).set({ barcode: input.barcode }).where(and(eq(variants.productId, p.id), eq(variants.sku, input.variantSku))).returning();
          await this.support.audit('product', p, p.sku, `Barcode on ${found(row, 'Variant').sku}`);
        });
      },
    },
  };

  private async saveDetails(user: SessionUser, sku: string, body: unknown) {
    allow(user);
    const text = (max: number) => z.string().trim().max(max).optional();
    const input = parse(
      z.object({
        description: text(5000),
        brand: text(80),
        category: text(80),
        tags: text(500),
        unit: text(20),
        packSize: z.coerce.number().int().min(1).max(10_000).optional(),
        specs: text(3000),
        barcode: text(32),
        seoTitle: text(120),
        seoDescription: text(300),
        channels: z.string().max(60).optional(),
        uploadKey: text(200),
        imageUrl: z.url({ protocol: /^https$/ }).optional(),
        removeImages: z.string().optional(),
      }),
      body,
    );
    if (input.uploadKey) {
      const upload = await this.storage.verifyUpload(input.uploadKey);
      if (!upload.mime.startsWith('image/')) throw new AppError('invalid', 'Upload an image.');
    }
    return this.tx.withTx(async (tx) => {
      const p = await this.product(tx, sku);
      const category = input.category ? found((await tx.select().from(shopCategories).where(sql`lower(${shopCategories.name}) = lower(${input.category})`))[0], `Category ${input.category}`) : undefined;
      const added = input.uploadKey ?? input.imageUrl;
      const images = [...(input.removeImages ? [] : p.images), ...(added ? [added] : [])].slice(0, 12);
      const channels = input.channels === undefined ? undefined : csv(input.channels).map((c) => c.toLowerCase());
      if (channels?.some((c) => !['web', 'pos', 'whatsapp'].includes(c))) throw new AppError('invalid', 'Channels are web, pos and whatsapp.');
      await tx
        .update(products)
        .set({
          description: input.description,
          brand: input.brand,
          categoryId: category?.id,
          tags: input.tags === undefined ? undefined : csv(input.tags),
          unit: input.unit,
          packSize: input.packSize,
          specs: input.specs === undefined ? undefined : input.specs.split('\n').flatMap((l) => (l.includes(':') ? [{ name: l.slice(0, l.indexOf(':')).trim(), value: l.slice(l.indexOf(':') + 1).trim() }] : [])),
          barcode: input.barcode,
          seoTitle: input.seoTitle,
          seoDescription: input.seoDescription,
          channels: channels as ('web' | 'pos' | 'whatsapp')[] | undefined,
          images,
          image: images[0] ?? p.image,
        })
        .where(eq(products.id, p.id));
      await this.support.audit('product', p, p.sku, `Catalogue details of ${p.name}`);
    });
  }

  private async generate(user: SessionUser, sku: string, body: unknown) {
    allow(user);
    const { options } = parse(z.object({ options: z.string().max(500) }), body);
    const axes = Object.fromEntries(
      options.split(';').map((part) => {
        const [name, values] = part.split(':');
        const list = csv(values ?? '');
        if (!name?.trim() || !list.length) throw new AppError('invalid', 'Write options as "Size: S, M; Colour: Red".');
        return [name.trim(), [...new Set(list)]];
      }),
    );
    const combos = matrix(axes);
    if (combos.length > 50) throw new AppError('invalid', 'At most 50 combinations.');
    return this.tx.withTx(async (tx) => {
      const p = await this.product(tx, sku);
      const have = await tx.select().from(variants).where(eq(variants.productId, p.id));
      const same = (o: unknown, c: Record<string, string>) => JSON.stringify(Object.entries((o ?? {}) as object).sort()) === JSON.stringify(Object.entries(c).sort());
      const missing = combos.filter((c) => !have.some((v) => same(v.options, c)));
      if (missing.length) await tx.insert(variants).values(missing.map((c) => ({ ...tenant(), productId: p.id, options: c, sku: `${p.sku}-${Object.values(c).map(slugify).join('-')}`.toUpperCase() })));
      await this.support.audit('product', p, p.sku, `Added ${missing.length} variants`);
      return { added: missing.length };
    });
  }

  readonly reviews: Section = {
    list: (_u, q) =>
      this.tx.withTx(async (tx) => {
        const page = await paged(
          tx,
          sql`select r.id, p.name as product, r.name, r.rating, r.body, r.status, r.created_at as "createdAt"
              from commerce.reviews r join ecommerce.products p on p.id = r.product_id where r.company_id = ${tenant().companyId}`,
          q,
          { sorts: ['createdAt', 'rating', 'product'], fallback: '-createdAt', search: ['product', 'name', 'body'], status: true },
        );
        for (const r of page.items) r.actions = r.status === 'pending' ? ['approve', 'reject'] : r.status === 'approved' ? ['reject'] : ['approve'];
        return page;
      }),
    verbs: {
      approve: (user, id) => this.moderate(user, id, 'approved'),
      reject: (user, id) => this.moderate(user, id, 'rejected'),
    },
  };

  private moderate(user: SessionUser, id: string, status: 'approved' | 'rejected') {
    allow(user);
    return this.tx.withTx(async (tx) => {
      const [row] = await tx.update(reviews).set({ status }).where(eq(reviews.id, id)).returning();
      await this.support.audit('review', found(row, 'Review'), row!.name, `Review ${status}`);
    });
  }

  /** Extras the product page needs on top of the catalogue: gallery, text, specs and approved reviews. */
  publicProduct(slug: string) {
    return this.tx.withTx(async (tx) => {
      const p = found((await tx.select().from(products).where(and(eq(products.slug, slug), eq(products.status, 'active'), sql`${products.channels} ? 'web'`)))[0], 'Product');
      const approved = await tx.select({ name: reviews.name, rating: reviews.rating, body: reviews.body, at: reviews.createdAt }).from(reviews).where(and(eq(reviews.productId, p.id), eq(reviews.status, 'approved'))).orderBy(desc(reviews.createdAt)).limit(50);
      return {
        description: p.description,
        brand: p.brand,
        unit: p.unit,
        packSize: p.packSize,
        specs: p.specs,
        tags: p.tags,
        seoTitle: p.seoTitle,
        seoDescription: p.seoDescription,
        images: await this.images(p.images.length ? p.images : p.image ? [p.image] : []),
        rating: approved.length ? Math.round((approved.reduce((n, r) => n + r.rating, 0) / approved.length) * 10) / 10 : null,
        reviews: approved,
      };
    });
  }

  /** Product feed for social shops and marketplaces (Google/Meta CSV columns). */
  feed(siteUrl: string) {
    return this.tx.withTx(async (tx) => {
      const rows = await tx.select().from(products).where(and(eq(products.status, 'active'), sql`${products.channels} ? 'web'`)).limit(2000);
      const all = rows.length ? await tx.select().from(variants).where(inArray(variants.productId, rows.map((p) => p.id))) : [];
      // A leading = + - @ would run as a formula in a spreadsheet.
      const cell = (v: unknown) => `"${String(v ?? '').replace(/^[=+\-@]/, "'$&").replace(/"/g, '""')}"`;
      const lines = await Promise.all(
        all.map(async (v) => {
          const p = rows.find((x) => x.id === v.productId)!;
          const [image] = await this.images(p.image ? [p.image] : []);
          return [v.sku, p.name, p.description, `${v.price ?? p.price} RWF`, p.brand, v.barcode ?? p.barcode, `${siteUrl}/shop/product/${p.slug}`, image].map(cell).join(',');
        }),
      );
      return ['id,title,description,price,brand,gtin,link,image_link', ...lines].join('\n');
    });
  }
}
