import { Body, Controller, Get, Headers, Param, Patch, Post, Query } from '@nestjs/common';
import type { z } from 'zod';
import { ifMatch } from '../identity/users.controller.js';
import { Can, CurrentUser } from '../shared/auth/decorators.js';
import type { SessionUser } from '../shared/auth/session-user.js';
import { Idempotent } from '../shared/idempotency/index.js';
import * as s from './ecommerce.schemas.js';
import { InventoryService } from './inventory.service.js';
import { PartiesService } from './parties.service.js';
import { ProductsService } from './products.service.js';
import { ReportsService } from './reports.service.js';

const Sku = () => Param('sku', { schema: s.refParam });
const Slug = () => Param('slug', { schema: s.refParam });

/** Catalogue, stock, customers, suppliers and the store overview. */
@Controller()
export class ShopController {
  constructor(
    private readonly products: ProductsService,
    private readonly inventory: InventoryService,
    private readonly parties: PartiesService,
    private readonly reports: ReportsService,
  ) {}

  @Get('shop/overview')
  @Can('ecommerce', 'view')
  overview(@CurrentUser() me: SessionUser, @Query({ schema: s.periodQuery }) q: z.output<typeof s.periodQuery>) {
    return this.reports.overview(me, q.from, q.to);
  }

  @Get('products')
  @Can('ecommerce', 'view')
  list(@CurrentUser() me: SessionUser, @Query({ schema: s.productsQuery }) q: z.output<typeof s.productsQuery>) {
    return this.products.list(me, q);
  }

  @Get('products/:sku')
  @Can('ecommerce', 'view')
  get(@CurrentUser() me: SessionUser, @Sku() sku: string) {
    return this.products.get(me, sku);
  }

  @Post('products')
  @Can('ecommerce', 'create')
  @Idempotent()
  create(@CurrentUser() me: SessionUser, @Body({ schema: s.createProductBody }) body: z.output<typeof s.createProductBody>) {
    return this.products.create(me, body);
  }

  @Patch('products/:sku')
  @Can('ecommerce', 'edit')
  update(@CurrentUser() me: SessionUser, @Sku() sku: string, @Body({ schema: s.updateProductBody }) body: z.output<typeof s.updateProductBody>, @Headers('if-match') match?: string) {
    return this.products.update(me, sku, body, ifMatch(match));
  }

  @Post('products/:sku/undo')
  @Can('ecommerce', 'edit')
  undo(@CurrentUser() me: SessionUser, @Sku() sku: string) {
    return this.products.undo(me, sku);
  }

  @Post('products/:sku/archive')
  @Can('ecommerce', 'edit')
  archive(@CurrentUser() me: SessionUser, @Sku() sku: string, @Body({ schema: s.archiveBody }) body: z.output<typeof s.archiveBody>) {
    return this.products.setArchived(me, sku, body.archived);
  }

  @Post('products/:sku/duplicate')
  @Can('ecommerce', 'create')
  @Idempotent()
  duplicate(@CurrentUser() me: SessionUser, @Sku() sku: string) {
    return this.products.duplicate(me, sku);
  }

  @Get('inventory')
  @Can('ecommerce', 'view')
  stock(@CurrentUser() me: SessionUser, @Query({ schema: s.inventoryQuery }) q: z.output<typeof s.inventoryQuery>) {
    return this.inventory.get(me, q);
  }

  @Post('stock-adjustments')
  @Can('ecommerce', 'edit')
  @Idempotent()
  adjust(@CurrentUser() me: SessionUser, @Body({ schema: s.adjustBody }) body: z.output<typeof s.adjustBody>) {
    return this.inventory.adjust(me, body);
  }

  @Post('stock-adjustments/:ref/reverse')
  @Can('ecommerce', 'edit')
  @Idempotent()
  reverse(@CurrentUser() me: SessionUser, @Param('ref', { schema: s.refParam }) ref: string) {
    return this.inventory.reverse(me, ref);
  }

  @Get('customers')
  @Can('ecommerce', 'view')
  customers(@Query({ schema: s.customersQuery }) q: z.output<typeof s.customersQuery>) {
    return this.parties.listCustomers(q);
  }

  @Get('customers/:slug')
  @Can('ecommerce', 'view')
  customer(@Slug() slug: string) {
    return this.parties.getCustomer(slug);
  }

  @Post('customers')
  @Can('ecommerce', 'create')
  @Idempotent()
  addCustomer(@CurrentUser() me: SessionUser, @Body({ schema: s.createCustomerBody }) body: z.output<typeof s.createCustomerBody>) {
    return this.parties.createCustomer(me, body);
  }

  @Get('suppliers')
  @Can('ecommerce', 'view')
  suppliers(@Query({ schema: s.suppliersQuery }) q: z.output<typeof s.suppliersQuery>) {
    return this.parties.listSuppliers(q);
  }

  @Get('suppliers/:slug')
  @Can('ecommerce', 'view')
  supplier(@CurrentUser() me: SessionUser, @Slug() slug: string) {
    return this.parties.getSupplier(me, slug);
  }

  @Post('suppliers')
  @Can('ecommerce', 'create')
  @Idempotent()
  addSupplier(@CurrentUser() me: SessionUser, @Body({ schema: s.createSupplierBody }) body: z.output<typeof s.createSupplierBody>) {
    return this.parties.createSupplier(me, body);
  }
}
