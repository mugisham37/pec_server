ALTER TABLE "events"."ticket_sales" ADD COLUMN "buyer_email" text;--> statement-breakpoint
CREATE INDEX "rent_invoices_company_id_period_index" ON "real_estate"."rent_invoices" ("company_id","period");--> statement-breakpoint
CREATE INDEX "rent_invoices_company_id_due_date_index" ON "real_estate"."rent_invoices" ("company_id","due_date");--> statement-breakpoint
CREATE INDEX "rent_payments_company_id_paid_at_index" ON "real_estate"."rent_payments" ("company_id","paid_at");--> statement-breakpoint
CREATE INDEX "events_company_id_starts_at_index" ON "events"."events" ("company_id","starts_at");--> statement-breakpoint
CREATE INDEX "ticket_sales_event_id_sold_at_index" ON "events"."ticket_sales" ("event_id","sold_at");--> statement-breakpoint
CREATE INDEX "ticket_sales_company_id_sold_at_index" ON "events"."ticket_sales" ("company_id","sold_at");--> statement-breakpoint
CREATE INDEX "orders_company_id_placed_at_index" ON "ecommerce"."orders" ("company_id","placed_at");--> statement-breakpoint
CREATE INDEX "orders_company_id_delivered_at_index" ON "ecommerce"."orders" ("company_id","delivered_at");--> statement-breakpoint
CREATE INDEX "returns_company_id_requested_at_index" ON "ecommerce"."returns" ("company_id","requested_at");