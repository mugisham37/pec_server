ALTER TYPE "checkout_status" ADD VALUE 'cod';--> statement-breakpoint
CREATE TABLE "identity"."party_passkeys" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"credential_id" text NOT NULL UNIQUE,
	"user_id" uuid NOT NULL,
	"user_handle" text NOT NULL,
	"public_key" text NOT NULL,
	"algorithm" text NOT NULL,
	"counter" integer DEFAULT 0 NOT NULL,
	"transports" jsonb,
	"last_used_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "finance"."payment_methods" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"party_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"label" text DEFAULT '' NOT NULL,
	"secret" text NOT NULL,
	"last4" text NOT NULL,
	"bank" text,
	"is_default" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE "real_estate"."bill_runs" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"ref" text NOT NULL,
	"status" text NOT NULL,
	"property_id" uuid,
	"unit_id" uuid,
	"lease_id" uuid,
	"party_id" uuid,
	"parent_id" uuid NOT NULL,
	"assignee_id" uuid,
	"amount" bigint,
	"due_on" date,
	"at" timestamp with time zone,
	"key" text,
	"data" jsonb DEFAULT '{}' NOT NULL,
	"period" text GENERATED ALWAYS AS (data->>'period') STORED,
	CONSTRAINT "bill_runs_company_id_ref_unique" UNIQUE("company_id","ref")
);
--> statement-breakpoint
CREATE TABLE "real_estate"."charge_pools" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"ref" text NOT NULL,
	"status" text NOT NULL,
	"property_id" uuid NOT NULL,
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
	"monthly" bigint GENERATED ALWAYS AS ((data->>'monthly')::bigint) STORED,
	"split" text GENERATED ALWAYS AS (data->>'split') STORED,
	CONSTRAINT "charge_pools_company_id_ref_unique" UNIQUE("company_id","ref"),
	CONSTRAINT "charge_pools_split_check" CHECK (data->>'split' in ('size', 'equal')),
	CONSTRAINT "charge_pools_monthly_check" CHECK ((data->>'monthly')::bigint >= 0)
);
--> statement-breakpoint
CREATE TABLE "real_estate"."deposit_settlements" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"ref" text NOT NULL,
	"status" text NOT NULL,
	"property_id" uuid,
	"unit_id" uuid,
	"lease_id" uuid NOT NULL,
	"party_id" uuid,
	"parent_id" uuid,
	"assignee_id" uuid,
	"amount" bigint,
	"due_on" date,
	"at" timestamp with time zone,
	"key" text,
	"data" jsonb DEFAULT '{}' NOT NULL,
	"held" bigint GENERATED ALWAYS AS ((data->>'held')::bigint) STORED,
	CONSTRAINT "deposit_settlements_company_id_ref_unique" UNIQUE("company_id","ref"),
	CONSTRAINT "deposit_settlements_refund_check" CHECK (amount >= 0 and amount <= (data->>'held')::bigint)
);
--> statement-breakpoint
CREATE TABLE "real_estate"."listings" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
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
	"market" text GENERATED ALWAYS AS (data->>'kind') STORED,
	"district" text GENERATED ALWAYS AS (data->>'district') STORED,
	"bedrooms" integer GENERATED ALWAYS AS ((data->>'bedrooms')::int) STORED,
	CONSTRAINT "listings_company_id_ref_unique" UNIQUE("company_id","ref"),
	CONSTRAINT "listings_market_check" CHECK (data->>'kind' in ('rent', 'sale')),
	CONSTRAINT "listings_price_check" CHECK (amount > 0)
);
--> statement-breakpoint
CREATE TABLE "real_estate"."meter_readings" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"ref" text NOT NULL,
	"status" text NOT NULL,
	"property_id" uuid,
	"unit_id" uuid,
	"lease_id" uuid,
	"party_id" uuid,
	"parent_id" uuid NOT NULL,
	"assignee_id" uuid,
	"amount" bigint,
	"due_on" date,
	"at" timestamp with time zone,
	"key" text,
	"data" jsonb DEFAULT '{}' NOT NULL,
	"reading" numeric GENERATED ALWAYS AS ((data->>'value')::numeric) STORED,
	"used" numeric GENERATED ALWAYS AS ((data->>'used')::numeric) STORED,
	CONSTRAINT "meter_readings_company_id_ref_unique" UNIQUE("company_id","ref"),
	CONSTRAINT "meter_readings_forward_check" CHECK ((data->>'value')::numeric >= (data->>'previous')::numeric)
);
--> statement-breakpoint
CREATE TABLE "real_estate"."meters" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"ref" text NOT NULL,
	"status" text NOT NULL,
	"property_id" uuid,
	"unit_id" uuid NOT NULL,
	"lease_id" uuid,
	"party_id" uuid,
	"parent_id" uuid,
	"assignee_id" uuid,
	"amount" bigint,
	"due_on" date,
	"at" timestamp with time zone,
	"key" text,
	"data" jsonb DEFAULT '{}' NOT NULL,
	"utility" text GENERATED ALWAYS AS (data->>'type') STORED,
	"number" text GENERATED ALWAYS AS (data->>'number') STORED,
	"rate" bigint GENERATED ALWAYS AS ((data->>'rate')::bigint) STORED,
	CONSTRAINT "meters_company_id_ref_unique" UNIQUE("company_id","ref"),
	CONSTRAINT "meters_type_check" CHECK (data->>'type' in ('electricity', 'water')),
	CONSTRAINT "meters_rate_check" CHECK ((data->>'rate')::bigint > 0)
);
--> statement-breakpoint
CREATE TABLE "real_estate"."payment_plans" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"ref" text NOT NULL,
	"status" text NOT NULL,
	"property_id" uuid,
	"unit_id" uuid,
	"lease_id" uuid NOT NULL,
	"party_id" uuid,
	"parent_id" uuid,
	"assignee_id" uuid,
	"amount" bigint,
	"due_on" date,
	"at" timestamp with time zone,
	"key" text,
	"data" jsonb DEFAULT '{}' NOT NULL,
	"instalments" integer GENERATED ALWAYS AS ((data->>'instalments')::int) STORED,
	CONSTRAINT "payment_plans_company_id_ref_unique" UNIQUE("company_id","ref"),
	CONSTRAINT "payment_plans_instalments_check" CHECK ((data->>'instalments')::int between 2 and 24),
	CONSTRAINT "payment_plans_amount_check" CHECK (amount > 0)
);
--> statement-breakpoint
CREATE TABLE "commerce"."shop_settings" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL UNIQUE,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"count_variance_limit" bigint DEFAULT 100000 NOT NULL,
	"courier_url" text,
	"courier_key" text
);
--> statement-breakpoint
ALTER TABLE "compliance"."payroll_lines" ADD COLUMN "staff_id" uuid;--> statement-breakpoint
ALTER TABLE "commerce"."checkout_orders" ADD COLUMN "stored_value" jsonb;--> statement-breakpoint
ALTER TABLE "identity"."party_accounts" ADD COLUMN "password_hash" text;--> statement-breakpoint
ALTER TABLE "identity"."party_accounts" ADD COLUMN "failed_sign_ins" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "identity"."party_accounts" ADD COLUMN "locked_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "identity"."party_sessions" ADD COLUMN "device_hash" text;--> statement-breakpoint
ALTER TABLE "commerce"."claims" ADD COLUMN "replacement_ref" text;--> statement-breakpoint
ALTER TABLE "commerce"."claims" ADD COLUMN "refund_due" bigint;--> statement-breakpoint
ALTER TABLE "compliance"."payroll_lines" ALTER COLUMN "user_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "compliance"."payroll_lines" ADD CONSTRAINT "payroll_lines_company_id_period_staff_id_unique" UNIQUE("company_id","period","staff_id");--> statement-breakpoint
CREATE INDEX "payroll_lines_staff_id_index" ON "compliance"."payroll_lines" ("staff_id");--> statement-breakpoint
CREATE INDEX "party_passkeys_company_id_created_at_index" ON "identity"."party_passkeys" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "party_passkeys_credential_id_index" ON "identity"."party_passkeys" ("credential_id");--> statement-breakpoint
CREATE INDEX "party_passkeys_user_id_index" ON "identity"."party_passkeys" ("user_id");--> statement-breakpoint
CREATE INDEX "payment_methods_company_id_created_at_index" ON "finance"."payment_methods" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "payment_methods_party_id_index" ON "finance"."payment_methods" ("party_id");--> statement-breakpoint
CREATE UNIQUE INDEX "bill_runs_key_idx" ON "real_estate"."bill_runs" ("company_id","key") WHERE key is not null;--> statement-breakpoint
CREATE INDEX "bill_runs_company_id_status_id_index" ON "real_estate"."bill_runs" ("company_id","status","id");--> statement-breakpoint
CREATE INDEX "bill_runs_company_id_party_id_index" ON "real_estate"."bill_runs" ("company_id","party_id");--> statement-breakpoint
CREATE INDEX "bill_runs_company_id_parent_id_index" ON "real_estate"."bill_runs" ("company_id","parent_id");--> statement-breakpoint
CREATE INDEX "bill_runs_company_id_lease_id_index" ON "real_estate"."bill_runs" ("company_id","lease_id");--> statement-breakpoint
CREATE INDEX "bill_runs_company_id_property_id_index" ON "real_estate"."bill_runs" ("company_id","property_id");--> statement-breakpoint
CREATE UNIQUE INDEX "charge_pools_key_idx" ON "real_estate"."charge_pools" ("company_id","key") WHERE key is not null;--> statement-breakpoint
CREATE INDEX "charge_pools_company_id_status_id_index" ON "real_estate"."charge_pools" ("company_id","status","id");--> statement-breakpoint
CREATE INDEX "charge_pools_company_id_party_id_index" ON "real_estate"."charge_pools" ("company_id","party_id");--> statement-breakpoint
CREATE INDEX "charge_pools_company_id_parent_id_index" ON "real_estate"."charge_pools" ("company_id","parent_id");--> statement-breakpoint
CREATE INDEX "charge_pools_company_id_lease_id_index" ON "real_estate"."charge_pools" ("company_id","lease_id");--> statement-breakpoint
CREATE INDEX "charge_pools_company_id_property_id_index" ON "real_estate"."charge_pools" ("company_id","property_id");--> statement-breakpoint
CREATE UNIQUE INDEX "deposit_settlements_key_idx" ON "real_estate"."deposit_settlements" ("company_id","key") WHERE key is not null;--> statement-breakpoint
CREATE INDEX "deposit_settlements_company_id_status_id_index" ON "real_estate"."deposit_settlements" ("company_id","status","id");--> statement-breakpoint
CREATE INDEX "deposit_settlements_company_id_party_id_index" ON "real_estate"."deposit_settlements" ("company_id","party_id");--> statement-breakpoint
CREATE INDEX "deposit_settlements_company_id_parent_id_index" ON "real_estate"."deposit_settlements" ("company_id","parent_id");--> statement-breakpoint
CREATE INDEX "deposit_settlements_company_id_lease_id_index" ON "real_estate"."deposit_settlements" ("company_id","lease_id");--> statement-breakpoint
CREATE INDEX "deposit_settlements_company_id_property_id_index" ON "real_estate"."deposit_settlements" ("company_id","property_id");--> statement-breakpoint
CREATE UNIQUE INDEX "listings_key_idx" ON "real_estate"."listings" ("company_id","key") WHERE key is not null;--> statement-breakpoint
CREATE INDEX "listings_company_id_status_id_index" ON "real_estate"."listings" ("company_id","status","id");--> statement-breakpoint
CREATE INDEX "listings_company_id_party_id_index" ON "real_estate"."listings" ("company_id","party_id");--> statement-breakpoint
CREATE INDEX "listings_company_id_parent_id_index" ON "real_estate"."listings" ("company_id","parent_id");--> statement-breakpoint
CREATE INDEX "listings_company_id_lease_id_index" ON "real_estate"."listings" ("company_id","lease_id");--> statement-breakpoint
CREATE INDEX "listings_company_id_property_id_index" ON "real_estate"."listings" ("company_id","property_id");--> statement-breakpoint
CREATE INDEX "listings_company_id_status_market_district_amount_index" ON "real_estate"."listings" ("company_id","status","market","district","amount");--> statement-breakpoint
CREATE UNIQUE INDEX "meter_readings_key_idx" ON "real_estate"."meter_readings" ("company_id","key") WHERE key is not null;--> statement-breakpoint
CREATE INDEX "meter_readings_company_id_status_id_index" ON "real_estate"."meter_readings" ("company_id","status","id");--> statement-breakpoint
CREATE INDEX "meter_readings_company_id_party_id_index" ON "real_estate"."meter_readings" ("company_id","party_id");--> statement-breakpoint
CREATE INDEX "meter_readings_company_id_parent_id_index" ON "real_estate"."meter_readings" ("company_id","parent_id");--> statement-breakpoint
CREATE INDEX "meter_readings_company_id_lease_id_index" ON "real_estate"."meter_readings" ("company_id","lease_id");--> statement-breakpoint
CREATE INDEX "meter_readings_company_id_property_id_index" ON "real_estate"."meter_readings" ("company_id","property_id");--> statement-breakpoint
CREATE UNIQUE INDEX "meters_key_idx" ON "real_estate"."meters" ("company_id","key") WHERE key is not null;--> statement-breakpoint
CREATE INDEX "meters_company_id_status_id_index" ON "real_estate"."meters" ("company_id","status","id");--> statement-breakpoint
CREATE INDEX "meters_company_id_party_id_index" ON "real_estate"."meters" ("company_id","party_id");--> statement-breakpoint
CREATE INDEX "meters_company_id_parent_id_index" ON "real_estate"."meters" ("company_id","parent_id");--> statement-breakpoint
CREATE INDEX "meters_company_id_lease_id_index" ON "real_estate"."meters" ("company_id","lease_id");--> statement-breakpoint
CREATE INDEX "meters_company_id_property_id_index" ON "real_estate"."meters" ("company_id","property_id");--> statement-breakpoint
CREATE UNIQUE INDEX "payment_plans_key_idx" ON "real_estate"."payment_plans" ("company_id","key") WHERE key is not null;--> statement-breakpoint
CREATE INDEX "payment_plans_company_id_status_id_index" ON "real_estate"."payment_plans" ("company_id","status","id");--> statement-breakpoint
CREATE INDEX "payment_plans_company_id_party_id_index" ON "real_estate"."payment_plans" ("company_id","party_id");--> statement-breakpoint
CREATE INDEX "payment_plans_company_id_parent_id_index" ON "real_estate"."payment_plans" ("company_id","parent_id");--> statement-breakpoint
CREATE INDEX "payment_plans_company_id_lease_id_index" ON "real_estate"."payment_plans" ("company_id","lease_id");--> statement-breakpoint
CREATE INDEX "payment_plans_company_id_property_id_index" ON "real_estate"."payment_plans" ("company_id","property_id");--> statement-breakpoint
CREATE UNIQUE INDEX "payment_plans_active_idx" ON "real_estate"."payment_plans" ("company_id","lease_id") WHERE status = 'active';--> statement-breakpoint
CREATE INDEX "shop_settings_company_id_created_at_index" ON "commerce"."shop_settings" ("company_id","created_at");--> statement-breakpoint
ALTER TABLE "identity"."party_passkeys" ADD CONSTRAINT "party_passkeys_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "finance"."payment_methods" ADD CONSTRAINT "payment_methods_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "real_estate"."bill_runs" ADD CONSTRAINT "bill_runs_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "real_estate"."bill_runs" ADD CONSTRAINT "bill_runs_parent_id_charge_pools_id_fkey" FOREIGN KEY ("parent_id") REFERENCES "real_estate"."charge_pools"("id");--> statement-breakpoint
ALTER TABLE "real_estate"."charge_pools" ADD CONSTRAINT "charge_pools_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "real_estate"."charge_pools" ADD CONSTRAINT "charge_pools_property_id_properties_id_fkey" FOREIGN KEY ("property_id") REFERENCES "real_estate"."properties"("id");--> statement-breakpoint
ALTER TABLE "real_estate"."deposit_settlements" ADD CONSTRAINT "deposit_settlements_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "real_estate"."deposit_settlements" ADD CONSTRAINT "deposit_settlements_lease_id_leases_id_fkey" FOREIGN KEY ("lease_id") REFERENCES "real_estate"."leases"("id");--> statement-breakpoint
ALTER TABLE "real_estate"."listings" ADD CONSTRAINT "listings_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "real_estate"."meter_readings" ADD CONSTRAINT "meter_readings_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "real_estate"."meter_readings" ADD CONSTRAINT "meter_readings_parent_id_meters_id_fkey" FOREIGN KEY ("parent_id") REFERENCES "real_estate"."meters"("id");--> statement-breakpoint
ALTER TABLE "real_estate"."meters" ADD CONSTRAINT "meters_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "real_estate"."meters" ADD CONSTRAINT "meters_unit_id_units_id_fkey" FOREIGN KEY ("unit_id") REFERENCES "real_estate"."units"("id");--> statement-breakpoint
ALTER TABLE "real_estate"."payment_plans" ADD CONSTRAINT "payment_plans_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "real_estate"."payment_plans" ADD CONSTRAINT "payment_plans_lease_id_leases_id_fkey" FOREIGN KEY ("lease_id") REFERENCES "real_estate"."leases"("id");--> statement-breakpoint
ALTER TABLE "commerce"."shop_settings" ADD CONSTRAINT "shop_settings_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");