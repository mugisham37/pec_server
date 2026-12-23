ALTER TYPE "party_role" ADD VALUE 'unit-owner';--> statement-breakpoint
CREATE TABLE "platform"."plans" (
	"code" text PRIMARY KEY,
	"name" text NOT NULL,
	"monthly" bigint NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "platform"."company_invoices" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"ref" text NOT NULL UNIQUE,
	"period" text NOT NULL,
	"plan" text NOT NULL,
	"amount" bigint NOT NULL,
	"due_on" date NOT NULL,
	"status" text DEFAULT 'issued' NOT NULL,
	"paid_at" timestamp with time zone,
	"suspended" boolean DEFAULT false NOT NULL,
	CONSTRAINT "company_invoices_company_id_period_unique" UNIQUE("company_id","period")
);
--> statement-breakpoint
CREATE TABLE "platform"."settings" (
	"key" text PRIMARY KEY,
	"value" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "platform"."company_invoices" ADD CONSTRAINT "company_invoices_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");