CREATE TYPE "leave_status" AS ENUM('requested', 'approved', 'rejected', 'cancelled');--> statement-breakpoint
CREATE TYPE "payroll_run_status" AS ENUM('pending-approval', 'approved', 'rejected', 'posted');--> statement-breakpoint
CREATE TYPE "staff_category" AS ENUM('employee', 'casual');--> statement-breakpoint
CREATE TYPE "staff_status" AS ENUM('active', 'left');--> statement-breakpoint
CREATE TYPE "data_request_kind" AS ENUM('export', 'erasure');--> statement-breakpoint
CREATE TYPE "data_request_status" AS ENUM('requested', 'approved', 'rejected', 'done', 'failed');--> statement-breakpoint
CREATE TYPE "gate_direction" AS ENUM('in', 'out');--> statement-breakpoint
ALTER TYPE "rent_invoice_kind" ADD VALUE 'service-charge';--> statement-breakpoint
ALTER TYPE "rent_invoice_kind" ADD VALUE 'utility';--> statement-breakpoint
ALTER TYPE "rent_invoice_kind" ADD VALUE 'extra';--> statement-breakpoint
ALTER TYPE "sale_channel" ADD VALUE 'agent';--> statement-breakpoint
ALTER TYPE "payment_purpose" ADD VALUE 'event-payout';--> statement-breakpoint
ALTER TYPE "payment_purpose" ADD VALUE 'ticket-upgrade';--> statement-breakpoint
CREATE TABLE "platform"."announcements" (
	"id" uuid PRIMARY KEY,
	"message" text NOT NULL,
	"level" text DEFAULT 'info' NOT NULL,
	"surfaces" text[] NOT NULL,
	"starts_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ends_at" timestamp with time zone,
	"removed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "platform"."company_features" (
	"company_id" uuid,
	"feature" text,
	"enabled" boolean NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "company_features_pkey" PRIMARY KEY("company_id","feature")
);
--> statement-breakpoint
CREATE TABLE "platform"."audit_events" (
	"seq" bigint PRIMARY KEY,
	"at" timestamp with time zone NOT NULL,
	"actor_id" uuid NOT NULL,
	"action" text NOT NULL,
	"entity" text NOT NULL,
	"entity_id" text NOT NULL,
	"company_id" uuid,
	"summary" text NOT NULL,
	"reason" text,
	"detail" jsonb,
	"prev_hash" text NOT NULL,
	"hash" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "compliance"."attendance" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"staff_id" uuid NOT NULL,
	"day" date NOT NULL,
	"in_at" timestamp with time zone NOT NULL,
	"out_at" timestamp with time zone,
	"source" text DEFAULT 'console' NOT NULL,
	CONSTRAINT "attendance_staff_id_day_unique" UNIQUE("staff_id","day")
);
--> statement-breakpoint
CREATE TABLE "compliance"."leave_requests" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"staff_id" uuid NOT NULL,
	"type_id" uuid NOT NULL,
	"start_date" date NOT NULL,
	"end_date" date NOT NULL,
	"days" integer NOT NULL,
	"status" "leave_status" DEFAULT 'requested'::"leave_status" NOT NULL,
	"reason" text DEFAULT '' NOT NULL,
	"decided_by_id" uuid,
	"decided_at" timestamp with time zone,
	"decision_note" text
);
--> statement-breakpoint
CREATE TABLE "compliance"."leave_types" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"name" text NOT NULL,
	"days_per_year" integer NOT NULL,
	"paid" boolean DEFAULT true NOT NULL,
	CONSTRAINT "leave_types_company_id_name_unique" UNIQUE("company_id","name")
);
--> statement-breakpoint
CREATE TABLE "compliance"."payroll_runs" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"period" text NOT NULL,
	"status" "payroll_run_status" NOT NULL,
	"gross" bigint NOT NULL,
	"net" bigint NOT NULL,
	"submitted_by_id" uuid NOT NULL,
	"approved_by_id" uuid,
	"approved_at" timestamp with time zone,
	"note" text,
	CONSTRAINT "payroll_runs_company_id_period_unique" UNIQUE("company_id","period")
);
--> statement-breakpoint
CREATE TABLE "compliance"."property_taxes" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"property_id" uuid NOT NULL,
	"year" integer NOT NULL,
	"assessed_value" bigint NOT NULL,
	"rate_bps" integer NOT NULL,
	"amount" bigint NOT NULL,
	"due_date" date NOT NULL,
	"paid_at" date,
	"reference" text,
	CONSTRAINT "property_taxes_property_id_year_unique" UNIQUE("property_id","year")
);
--> statement-breakpoint
CREATE TABLE "compliance"."staff_records" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"user_id" uuid,
	"name" text NOT NULL,
	"category" "staff_category" DEFAULT 'employee'::"staff_category" NOT NULL,
	"job_title" text DEFAULT '' NOT NULL,
	"department_id" "department" NOT NULL,
	"start_date" date NOT NULL,
	"end_date" date,
	"basic" bigint DEFAULT 0 NOT NULL,
	"allowances" bigint DEFAULT 0 NOT NULL,
	"daily_rate" bigint DEFAULT 0 NOT NULL,
	"rssb_number" text,
	"phone_enc" text,
	"national_id_enc" text,
	"emergency_name" text,
	"emergency_phone_enc" text,
	"status" "staff_status" DEFAULT 'active'::"staff_status" NOT NULL,
	CONSTRAINT "staff_records_company_id_user_id_unique" UNIQUE("company_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "records"."audit_queue" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "records"."audit_queue_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"company_id" uuid NOT NULL,
	"event" jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "identity"."data_requests" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"party_id" uuid NOT NULL,
	"kind" "data_request_kind" NOT NULL,
	"status" "data_request_status" DEFAULT 'requested'::"data_request_status" NOT NULL,
	"reason" text NOT NULL,
	"decided_by_id" uuid,
	"decided_at" timestamp with time zone,
	"decision_note" text,
	"completed_at" timestamp with time zone,
	"result_enc" text,
	"error" text
);
--> statement-breakpoint
CREATE TABLE "work"."calendar_feeds" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"user_id" uuid NOT NULL UNIQUE,
	"token_hash" text NOT NULL UNIQUE
);
--> statement-breakpoint
CREATE TABLE "work"."support_replies" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"ticket_id" uuid NOT NULL,
	"from_staff" boolean NOT NULL,
	"user_id" uuid,
	"party_id" uuid,
	"body" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "real_estate"."rental_records" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"kind" text NOT NULL,
	"ref" text NOT NULL,
	"status" text NOT NULL,
	"property_id" uuid,
	"unit_id" uuid,
	"lease_id" uuid,
	"party_id" uuid,
	"parent_id" uuid,
	"assignee_id" uuid,
	"amount" bigint,
	"due_on" date,
	"at" timestamp with time zone,
	"key" text,
	"data" jsonb DEFAULT '{}' NOT NULL,
	CONSTRAINT "rental_records_company_id_kind_ref_unique" UNIQUE("company_id","kind","ref")
);
--> statement-breakpoint
CREATE TABLE "commerce"."business_accounts" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"customer_id" uuid NOT NULL,
	"credit_limit" bigint NOT NULL,
	"terms_days" integer DEFAULT 30 NOT NULL,
	CONSTRAINT "business_accounts_company_id_customer_id_unique" UNIQUE("company_id","customer_id")
);
--> statement-breakpoint
CREATE TABLE "commerce"."claims" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"ref" text NOT NULL,
	"order_id" uuid NOT NULL,
	"order_ref" text NOT NULL,
	"kind" text NOT NULL,
	"note" text NOT NULL,
	"serial" text,
	"status" text DEFAULT 'open' NOT NULL,
	"resolution" text,
	CONSTRAINT "claims_company_id_ref_unique" UNIQUE("company_id","ref")
);
--> statement-breakpoint
CREATE TABLE "commerce"."cod_handovers" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"rider_id" uuid NOT NULL,
	"expected" bigint NOT NULL,
	"received" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "commerce"."deliveries" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"order_id" uuid NOT NULL,
	"order_ref" text NOT NULL,
	"rider_id" uuid,
	"sequence" integer DEFAULT 0 NOT NULL,
	"code" text NOT NULL,
	"status" text DEFAULT 'assigned' NOT NULL,
	"proof" jsonb,
	"cod_collected" bigint,
	"handover_id" uuid,
	"courier_ref" text,
	"note" text,
	CONSTRAINT "deliveries_company_id_order_id_unique" UNIQUE("company_id","order_id")
);
--> statement-breakpoint
CREATE TABLE "commerce"."delivery_zones" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"name" text NOT NULL,
	"fee" bigint NOT NULL,
	"slots" jsonb DEFAULT '[]' NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	CONSTRAINT "delivery_zones_company_id_name_unique" UNIQUE("company_id","name")
);
--> statement-breakpoint
CREATE TABLE "commerce"."gift_cards" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"code" text NOT NULL,
	"kind" text DEFAULT 'gift' NOT NULL,
	"initial" bigint NOT NULL,
	"balance" bigint NOT NULL,
	"party_id" uuid,
	"expires_on" date,
	CONSTRAINT "gift_cards_company_id_code_unique" UNIQUE("company_id","code")
);
--> statement-breakpoint
CREATE TABLE "commerce"."landed_costs" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"purchase_order_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"amount" bigint NOT NULL,
	"basis" text DEFAULT 'value' NOT NULL
);
--> statement-breakpoint
CREATE TABLE "commerce"."loyalty_entries" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"party_id" uuid NOT NULL,
	"points" integer NOT NULL,
	"reason" text NOT NULL,
	"order_ref" text,
	CONSTRAINT "loyalty_entries_company_id_order_ref_reason_unique" UNIQUE("company_id","order_ref","reason")
);
--> statement-breakpoint
CREATE TABLE "commerce"."po_confirmations" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"purchase_order_id" uuid NOT NULL,
	"delivery_date" date NOT NULL,
	"note" text
);
--> statement-breakpoint
CREATE TABLE "commerce"."pos_discounts" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"shift_id" uuid NOT NULL,
	"amount" bigint NOT NULL,
	"reason" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"decided_by_id" uuid
);
--> statement-breakpoint
CREATE TABLE "commerce"."pos_sales" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"shift_id" uuid NOT NULL,
	"client_id" text NOT NULL,
	"order_id" uuid NOT NULL,
	"order_ref" text NOT NULL,
	"total" bigint NOT NULL,
	"tenders" jsonb NOT NULL,
	"ebm_number" text,
	"ebm_at" timestamp with time zone,
	CONSTRAINT "pos_sales_company_id_client_id_unique" UNIQUE("company_id","client_id")
);
--> statement-breakpoint
CREATE TABLE "commerce"."pos_shifts" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"cashier_id" uuid NOT NULL,
	"opening_float" bigint NOT NULL,
	"counted" bigint,
	"expected" bigint,
	"closed_at" timestamp with time zone,
	"status" text DEFAULT 'open' NOT NULL
);
--> statement-breakpoint
CREATE TABLE "commerce"."quotes" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"ref" text NOT NULL,
	"customer_id" uuid NOT NULL,
	"lines" jsonb NOT NULL,
	"total" bigint NOT NULL,
	"valid_until" date NOT NULL,
	"status" text DEFAULT 'sent' NOT NULL,
	"order_ref" text,
	CONSTRAINT "quotes_company_id_ref_unique" UNIQUE("company_id","ref")
);
--> statement-breakpoint
CREATE TABLE "commerce"."reviews" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"product_id" uuid NOT NULL,
	"party_id" uuid NOT NULL,
	"name" text NOT NULL,
	"rating" integer NOT NULL,
	"body" text DEFAULT '' NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	CONSTRAINT "reviews_product_id_party_id_unique" UNIQUE("product_id","party_id")
);
--> statement-breakpoint
CREATE TABLE "commerce"."rfq_quotes" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"rfq_id" uuid NOT NULL,
	"supplier_id" uuid NOT NULL,
	"total" bigint NOT NULL,
	"unit_costs" jsonb DEFAULT '{}' NOT NULL,
	"lead_days" integer NOT NULL,
	"note" text,
	CONSTRAINT "rfq_quotes_rfq_id_supplier_id_unique" UNIQUE("rfq_id","supplier_id")
);
--> statement-breakpoint
CREATE TABLE "commerce"."rfqs" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"ref" text NOT NULL,
	"lines" jsonb NOT NULL,
	"supplier_ids" jsonb NOT NULL,
	"closes_on" date NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"po_ref" text,
	CONSTRAINT "rfqs_company_id_ref_unique" UNIQUE("company_id","ref")
);
--> statement-breakpoint
CREATE TABLE "commerce"."shop_categories" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"parent_id" uuid,
	CONSTRAINT "shop_categories_company_id_slug_unique" UNIQUE("company_id","slug")
);
--> statement-breakpoint
CREATE TABLE "commerce"."supplier_invoices" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"purchase_order_id" uuid NOT NULL,
	"supplier_id" uuid NOT NULL,
	"number" text NOT NULL,
	"net" bigint NOT NULL,
	"billed_on" date NOT NULL,
	"ordered" bigint NOT NULL,
	"received" bigint NOT NULL,
	"status" text NOT NULL,
	CONSTRAINT "supplier_invoices_company_id_supplier_id_number_unique" UNIQUE("company_id","supplier_id","number")
);
--> statement-breakpoint
CREATE TABLE "commerce"."supplier_returns" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"purchase_order_id" uuid NOT NULL,
	"supplier_id" uuid NOT NULL,
	"variant_id" uuid NOT NULL,
	"qty" integer NOT NULL,
	"amount" bigint NOT NULL,
	"reason" text NOT NULL,
	"credit_note" text
);
--> statement-breakpoint
CREATE TABLE "events"."event_records" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"event_id" uuid,
	"kind" text NOT NULL,
	"title" text NOT NULL,
	"status" text NOT NULL,
	"party_id" uuid,
	"amount" bigint DEFAULT 0 NOT NULL,
	"starts_at" timestamp with time zone,
	"ends_at" timestamp with time zone,
	"code" text,
	"data" jsonb DEFAULT '{}' NOT NULL
);
--> statement-breakpoint
CREATE TABLE "events"."gate_movements" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"event_id" uuid NOT NULL,
	"ticket_id" uuid,
	"record_id" uuid,
	"dir" "gate_direction" NOT NULL,
	"gate" text NOT NULL,
	"device_id" text NOT NULL,
	"at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "platform"."companies" ADD COLUMN "plan" text DEFAULT 'standard' NOT NULL;--> statement-breakpoint
ALTER TABLE "real_estate"."leases" ADD COLUMN "terms" jsonb;--> statement-breakpoint
ALTER TABLE "real_estate"."rent_invoices" ADD COLUMN "description" text;--> statement-breakpoint
ALTER TABLE "real_estate"."rent_invoices" ADD COLUMN "fx" jsonb;--> statement-breakpoint
ALTER TABLE "events"."tickets" ADD COLUMN "party_id" uuid;--> statement-breakpoint
ALTER TABLE "events"."tickets" ADD COLUMN "phone" text;--> statement-breakpoint
ALTER TABLE "ecommerce"."products" ADD COLUMN "description" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "ecommerce"."products" ADD COLUMN "images" jsonb DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE "ecommerce"."products" ADD COLUMN "specs" jsonb DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE "ecommerce"."products" ADD COLUMN "brand" text;--> statement-breakpoint
ALTER TABLE "ecommerce"."products" ADD COLUMN "category_id" uuid;--> statement-breakpoint
ALTER TABLE "ecommerce"."products" ADD COLUMN "tags" jsonb DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE "ecommerce"."products" ADD COLUMN "unit" text DEFAULT 'piece' NOT NULL;--> statement-breakpoint
ALTER TABLE "ecommerce"."products" ADD COLUMN "pack_size" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "ecommerce"."products" ADD COLUMN "seo_title" text;--> statement-breakpoint
ALTER TABLE "ecommerce"."products" ADD COLUMN "seo_description" text;--> statement-breakpoint
ALTER TABLE "ecommerce"."products" ADD COLUMN "channels" jsonb DEFAULT '["web","pos","whatsapp"]' NOT NULL;--> statement-breakpoint
ALTER TABLE "ecommerce"."variants" ADD COLUMN "barcode" text;--> statement-breakpoint
ALTER TABLE "compliance"."payroll_lines" ADD COLUMN "net" bigint;--> statement-breakpoint
ALTER TABLE "compliance"."payroll_lines" ADD COLUMN "paid_at" date;--> statement-breakpoint
ALTER TABLE "work"."support_tickets" ADD COLUMN "rating" integer;--> statement-breakpoint
ALTER TABLE "work"."support_tickets" ADD COLUMN "rating_comment" text;--> statement-breakpoint
ALTER TABLE "work"."support_tickets" ADD COLUMN "rated_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "ecommerce"."variants" ADD CONSTRAINT "variants_company_id_barcode_unique" UNIQUE("company_id","barcode");--> statement-breakpoint
CREATE INDEX "tickets_party_id_index" ON "events"."tickets" ("party_id");--> statement-breakpoint
CREATE INDEX "products_category_id_index" ON "ecommerce"."products" ("category_id");--> statement-breakpoint
CREATE INDEX "attendance_company_id_created_at_index" ON "compliance"."attendance" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "attendance_staff_id_index" ON "compliance"."attendance" ("staff_id");--> statement-breakpoint
CREATE INDEX "leave_requests_company_id_status_created_at_index" ON "compliance"."leave_requests" ("company_id","status","created_at");--> statement-breakpoint
CREATE INDEX "leave_requests_staff_id_index" ON "compliance"."leave_requests" ("staff_id");--> statement-breakpoint
CREATE INDEX "leave_requests_type_id_index" ON "compliance"."leave_requests" ("type_id");--> statement-breakpoint
CREATE INDEX "leave_requests_decided_by_id_index" ON "compliance"."leave_requests" ("decided_by_id");--> statement-breakpoint
CREATE INDEX "leave_types_company_id_created_at_index" ON "compliance"."leave_types" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "payroll_runs_company_id_status_created_at_index" ON "compliance"."payroll_runs" ("company_id","status","created_at");--> statement-breakpoint
CREATE INDEX "payroll_runs_submitted_by_id_index" ON "compliance"."payroll_runs" ("submitted_by_id");--> statement-breakpoint
CREATE INDEX "payroll_runs_approved_by_id_index" ON "compliance"."payroll_runs" ("approved_by_id");--> statement-breakpoint
CREATE INDEX "property_taxes_company_id_created_at_index" ON "compliance"."property_taxes" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "property_taxes_property_id_index" ON "compliance"."property_taxes" ("property_id");--> statement-breakpoint
CREATE INDEX "staff_records_company_id_status_created_at_index" ON "compliance"."staff_records" ("company_id","status","created_at");--> statement-breakpoint
CREATE INDEX "staff_records_user_id_index" ON "compliance"."staff_records" ("user_id");--> statement-breakpoint
CREATE INDEX "staff_records_department_id_index" ON "compliance"."staff_records" ("department_id");--> statement-breakpoint
CREATE INDEX "audit_queue_company_id_id_index" ON "records"."audit_queue" ("company_id","id");--> statement-breakpoint
CREATE INDEX "data_requests_company_id_status_created_at_index" ON "identity"."data_requests" ("company_id","status","created_at");--> statement-breakpoint
CREATE INDEX "data_requests_party_id_index" ON "identity"."data_requests" ("party_id");--> statement-breakpoint
CREATE INDEX "data_requests_decided_by_id_index" ON "identity"."data_requests" ("decided_by_id");--> statement-breakpoint
CREATE INDEX "calendar_feeds_company_id_created_at_index" ON "work"."calendar_feeds" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "calendar_feeds_user_id_index" ON "work"."calendar_feeds" ("user_id");--> statement-breakpoint
CREATE INDEX "support_replies_company_id_created_at_index" ON "work"."support_replies" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "support_replies_ticket_id_index" ON "work"."support_replies" ("ticket_id");--> statement-breakpoint
CREATE INDEX "support_replies_user_id_index" ON "work"."support_replies" ("user_id");--> statement-breakpoint
CREATE INDEX "support_replies_party_id_index" ON "work"."support_replies" ("party_id");--> statement-breakpoint
CREATE UNIQUE INDEX "rental_records_key_idx" ON "real_estate"."rental_records" ("company_id","kind","key") WHERE key is not null;--> statement-breakpoint
CREATE INDEX "rental_records_company_id_kind_status_id_index" ON "real_estate"."rental_records" ("company_id","kind","status","id");--> statement-breakpoint
CREATE INDEX "rental_records_company_id_party_id_index" ON "real_estate"."rental_records" ("company_id","party_id");--> statement-breakpoint
CREATE INDEX "rental_records_company_id_parent_id_index" ON "real_estate"."rental_records" ("company_id","parent_id");--> statement-breakpoint
CREATE INDEX "rental_records_company_id_lease_id_index" ON "real_estate"."rental_records" ("company_id","lease_id");--> statement-breakpoint
CREATE INDEX "rental_records_company_id_property_id_index" ON "real_estate"."rental_records" ("company_id","property_id");--> statement-breakpoint
CREATE INDEX "business_accounts_company_id_created_at_index" ON "commerce"."business_accounts" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "business_accounts_customer_id_index" ON "commerce"."business_accounts" ("customer_id");--> statement-breakpoint
CREATE INDEX "claims_company_id_status_created_at_index" ON "commerce"."claims" ("company_id","status","created_at");--> statement-breakpoint
CREATE INDEX "claims_order_id_index" ON "commerce"."claims" ("order_id");--> statement-breakpoint
CREATE INDEX "cod_handovers_company_id_created_at_index" ON "commerce"."cod_handovers" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "cod_handovers_rider_id_index" ON "commerce"."cod_handovers" ("rider_id");--> statement-breakpoint
CREATE INDEX "deliveries_company_id_status_created_at_index" ON "commerce"."deliveries" ("company_id","status","created_at");--> statement-breakpoint
CREATE INDEX "deliveries_order_id_index" ON "commerce"."deliveries" ("order_id");--> statement-breakpoint
CREATE INDEX "deliveries_rider_id_index" ON "commerce"."deliveries" ("rider_id");--> statement-breakpoint
CREATE INDEX "deliveries_handover_id_index" ON "commerce"."deliveries" ("handover_id");--> statement-breakpoint
CREATE INDEX "delivery_zones_company_id_created_at_index" ON "commerce"."delivery_zones" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "gift_cards_company_id_created_at_index" ON "commerce"."gift_cards" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "gift_cards_party_id_index" ON "commerce"."gift_cards" ("party_id");--> statement-breakpoint
CREATE INDEX "landed_costs_company_id_created_at_index" ON "commerce"."landed_costs" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "landed_costs_purchase_order_id_index" ON "commerce"."landed_costs" ("purchase_order_id");--> statement-breakpoint
CREATE INDEX "loyalty_entries_company_id_created_at_index" ON "commerce"."loyalty_entries" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "loyalty_entries_party_id_index" ON "commerce"."loyalty_entries" ("party_id");--> statement-breakpoint
CREATE INDEX "po_confirmations_company_id_created_at_index" ON "commerce"."po_confirmations" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "po_confirmations_purchase_order_id_index" ON "commerce"."po_confirmations" ("purchase_order_id");--> statement-breakpoint
CREATE INDEX "pos_discounts_company_id_status_created_at_index" ON "commerce"."pos_discounts" ("company_id","status","created_at");--> statement-breakpoint
CREATE INDEX "pos_discounts_shift_id_index" ON "commerce"."pos_discounts" ("shift_id");--> statement-breakpoint
CREATE INDEX "pos_discounts_decided_by_id_index" ON "commerce"."pos_discounts" ("decided_by_id");--> statement-breakpoint
CREATE INDEX "pos_sales_company_id_created_at_index" ON "commerce"."pos_sales" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "pos_sales_shift_id_index" ON "commerce"."pos_sales" ("shift_id");--> statement-breakpoint
CREATE INDEX "pos_sales_client_id_index" ON "commerce"."pos_sales" ("client_id");--> statement-breakpoint
CREATE INDEX "pos_sales_order_id_index" ON "commerce"."pos_sales" ("order_id");--> statement-breakpoint
CREATE INDEX "pos_shifts_company_id_status_created_at_index" ON "commerce"."pos_shifts" ("company_id","status","created_at");--> statement-breakpoint
CREATE INDEX "pos_shifts_cashier_id_index" ON "commerce"."pos_shifts" ("cashier_id");--> statement-breakpoint
CREATE INDEX "quotes_company_id_status_created_at_index" ON "commerce"."quotes" ("company_id","status","created_at");--> statement-breakpoint
CREATE INDEX "quotes_customer_id_index" ON "commerce"."quotes" ("customer_id");--> statement-breakpoint
CREATE INDEX "reviews_company_id_status_created_at_index" ON "commerce"."reviews" ("company_id","status","created_at");--> statement-breakpoint
CREATE INDEX "reviews_product_id_index" ON "commerce"."reviews" ("product_id");--> statement-breakpoint
CREATE INDEX "reviews_party_id_index" ON "commerce"."reviews" ("party_id");--> statement-breakpoint
CREATE INDEX "rfq_quotes_company_id_created_at_index" ON "commerce"."rfq_quotes" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "rfq_quotes_rfq_id_index" ON "commerce"."rfq_quotes" ("rfq_id");--> statement-breakpoint
CREATE INDEX "rfq_quotes_supplier_id_index" ON "commerce"."rfq_quotes" ("supplier_id");--> statement-breakpoint
CREATE INDEX "rfqs_company_id_status_created_at_index" ON "commerce"."rfqs" ("company_id","status","created_at");--> statement-breakpoint
CREATE INDEX "shop_categories_company_id_created_at_index" ON "commerce"."shop_categories" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "shop_categories_parent_id_index" ON "commerce"."shop_categories" ("parent_id");--> statement-breakpoint
CREATE INDEX "supplier_invoices_company_id_status_created_at_index" ON "commerce"."supplier_invoices" ("company_id","status","created_at");--> statement-breakpoint
CREATE INDEX "supplier_invoices_purchase_order_id_index" ON "commerce"."supplier_invoices" ("purchase_order_id");--> statement-breakpoint
CREATE INDEX "supplier_invoices_supplier_id_index" ON "commerce"."supplier_invoices" ("supplier_id");--> statement-breakpoint
CREATE INDEX "supplier_returns_company_id_created_at_index" ON "commerce"."supplier_returns" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "supplier_returns_purchase_order_id_index" ON "commerce"."supplier_returns" ("purchase_order_id");--> statement-breakpoint
CREATE INDEX "supplier_returns_supplier_id_index" ON "commerce"."supplier_returns" ("supplier_id");--> statement-breakpoint
CREATE INDEX "supplier_returns_variant_id_index" ON "commerce"."supplier_returns" ("variant_id");--> statement-breakpoint
CREATE INDEX "event_records_company_id_status_created_at_index" ON "events"."event_records" ("company_id","status","created_at");--> statement-breakpoint
CREATE INDEX "event_records_event_id_index" ON "events"."event_records" ("event_id");--> statement-breakpoint
CREATE INDEX "event_records_party_id_index" ON "events"."event_records" ("party_id");--> statement-breakpoint
CREATE INDEX "event_records_company_id_kind_event_id_index" ON "events"."event_records" ("company_id","kind","event_id");--> statement-breakpoint
CREATE UNIQUE INDEX "event_records_company_id_code_index" ON "events"."event_records" ("company_id","code") WHERE code is not null;--> statement-breakpoint
CREATE INDEX "gate_movements_company_id_created_at_index" ON "events"."gate_movements" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "gate_movements_event_id_index" ON "events"."gate_movements" ("event_id");--> statement-breakpoint
CREATE INDEX "gate_movements_ticket_id_index" ON "events"."gate_movements" ("ticket_id");--> statement-breakpoint
CREATE INDEX "gate_movements_record_id_index" ON "events"."gate_movements" ("record_id");--> statement-breakpoint
CREATE INDEX "gate_movements_device_id_index" ON "events"."gate_movements" ("device_id");--> statement-breakpoint
CREATE INDEX "gate_movements_event_id_at_index" ON "events"."gate_movements" ("event_id","at");--> statement-breakpoint
ALTER TABLE "platform"."company_features" ADD CONSTRAINT "company_features_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "platform"."audit_events" ADD CONSTRAINT "audit_events_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "compliance"."attendance" ADD CONSTRAINT "attendance_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "compliance"."attendance" ADD CONSTRAINT "attendance_staff_id_staff_records_id_fkey" FOREIGN KEY ("staff_id") REFERENCES "compliance"."staff_records"("id");--> statement-breakpoint
ALTER TABLE "compliance"."leave_requests" ADD CONSTRAINT "leave_requests_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "compliance"."leave_requests" ADD CONSTRAINT "leave_requests_staff_id_staff_records_id_fkey" FOREIGN KEY ("staff_id") REFERENCES "compliance"."staff_records"("id");--> statement-breakpoint
ALTER TABLE "compliance"."leave_requests" ADD CONSTRAINT "leave_requests_type_id_leave_types_id_fkey" FOREIGN KEY ("type_id") REFERENCES "compliance"."leave_types"("id");--> statement-breakpoint
ALTER TABLE "compliance"."leave_types" ADD CONSTRAINT "leave_types_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "compliance"."payroll_runs" ADD CONSTRAINT "payroll_runs_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "compliance"."property_taxes" ADD CONSTRAINT "property_taxes_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "compliance"."property_taxes" ADD CONSTRAINT "property_taxes_property_id_properties_id_fkey" FOREIGN KEY ("property_id") REFERENCES "real_estate"."properties"("id");--> statement-breakpoint
ALTER TABLE "compliance"."staff_records" ADD CONSTRAINT "staff_records_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "compliance"."staff_records" ADD CONSTRAINT "staff_records_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "identity"."users"("id");--> statement-breakpoint
ALTER TABLE "records"."audit_queue" ADD CONSTRAINT "audit_queue_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "identity"."data_requests" ADD CONSTRAINT "data_requests_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "identity"."data_requests" ADD CONSTRAINT "data_requests_party_id_parties_id_fkey" FOREIGN KEY ("party_id") REFERENCES "identity"."parties"("id");--> statement-breakpoint
ALTER TABLE "work"."calendar_feeds" ADD CONSTRAINT "calendar_feeds_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "work"."calendar_feeds" ADD CONSTRAINT "calendar_feeds_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "identity"."users"("id");--> statement-breakpoint
ALTER TABLE "work"."support_replies" ADD CONSTRAINT "support_replies_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "work"."support_replies" ADD CONSTRAINT "support_replies_ticket_id_support_tickets_id_fkey" FOREIGN KEY ("ticket_id") REFERENCES "work"."support_tickets"("id");--> statement-breakpoint
ALTER TABLE "real_estate"."rental_records" ADD CONSTRAINT "rental_records_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "commerce"."business_accounts" ADD CONSTRAINT "business_accounts_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "commerce"."claims" ADD CONSTRAINT "claims_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "commerce"."cod_handovers" ADD CONSTRAINT "cod_handovers_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "commerce"."deliveries" ADD CONSTRAINT "deliveries_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "commerce"."delivery_zones" ADD CONSTRAINT "delivery_zones_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "commerce"."gift_cards" ADD CONSTRAINT "gift_cards_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "commerce"."landed_costs" ADD CONSTRAINT "landed_costs_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "commerce"."loyalty_entries" ADD CONSTRAINT "loyalty_entries_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "commerce"."po_confirmations" ADD CONSTRAINT "po_confirmations_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "commerce"."pos_discounts" ADD CONSTRAINT "pos_discounts_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "commerce"."pos_discounts" ADD CONSTRAINT "pos_discounts_shift_id_pos_shifts_id_fkey" FOREIGN KEY ("shift_id") REFERENCES "commerce"."pos_shifts"("id");--> statement-breakpoint
ALTER TABLE "commerce"."pos_sales" ADD CONSTRAINT "pos_sales_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "commerce"."pos_sales" ADD CONSTRAINT "pos_sales_shift_id_pos_shifts_id_fkey" FOREIGN KEY ("shift_id") REFERENCES "commerce"."pos_shifts"("id");--> statement-breakpoint
ALTER TABLE "commerce"."pos_shifts" ADD CONSTRAINT "pos_shifts_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "commerce"."quotes" ADD CONSTRAINT "quotes_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "commerce"."reviews" ADD CONSTRAINT "reviews_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "commerce"."reviews" ADD CONSTRAINT "reviews_product_id_products_id_fkey" FOREIGN KEY ("product_id") REFERENCES "ecommerce"."products"("id");--> statement-breakpoint
ALTER TABLE "commerce"."rfq_quotes" ADD CONSTRAINT "rfq_quotes_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "commerce"."rfq_quotes" ADD CONSTRAINT "rfq_quotes_rfq_id_rfqs_id_fkey" FOREIGN KEY ("rfq_id") REFERENCES "commerce"."rfqs"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "commerce"."rfqs" ADD CONSTRAINT "rfqs_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "commerce"."shop_categories" ADD CONSTRAINT "shop_categories_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "commerce"."supplier_invoices" ADD CONSTRAINT "supplier_invoices_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "commerce"."supplier_returns" ADD CONSTRAINT "supplier_returns_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "events"."event_records" ADD CONSTRAINT "event_records_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "events"."event_records" ADD CONSTRAINT "event_records_event_id_events_id_fkey" FOREIGN KEY ("event_id") REFERENCES "events"."events"("id");--> statement-breakpoint
ALTER TABLE "events"."gate_movements" ADD CONSTRAINT "gate_movements_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "events"."gate_movements" ADD CONSTRAINT "gate_movements_event_id_events_id_fkey" FOREIGN KEY ("event_id") REFERENCES "events"."events"("id");--> statement-breakpoint
ALTER TABLE "events"."gate_movements" ADD CONSTRAINT "gate_movements_ticket_id_tickets_id_fkey" FOREIGN KEY ("ticket_id") REFERENCES "events"."tickets"("id");--> statement-breakpoint
ALTER TABLE "events"."gate_movements" ADD CONSTRAINT "gate_movements_record_id_event_records_id_fkey" FOREIGN KEY ("record_id") REFERENCES "events"."event_records"("id");