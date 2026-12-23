CREATE SCHEMA "platform";
--> statement-breakpoint
CREATE SCHEMA "identity";
--> statement-breakpoint
CREATE SCHEMA "org";
--> statement-breakpoint
CREATE SCHEMA "finance";
--> statement-breakpoint
CREATE SCHEMA "operations";
--> statement-breakpoint
CREATE SCHEMA "real_estate";
--> statement-breakpoint
CREATE SCHEMA "events";
--> statement-breakpoint
CREATE SCHEMA "ecommerce";
--> statement-breakpoint
CREATE SCHEMA "compliance";
--> statement-breakpoint
CREATE SCHEMA "records";
--> statement-breakpoint
CREATE SCHEMA "infra";
--> statement-breakpoint
CREATE TYPE "company_status" AS ENUM('active', 'suspended', 'archived');--> statement-breakpoint
CREATE TYPE "department" AS ENUM('real-estate', 'events', 'ecommerce', 'finance', 'admin');--> statement-breakpoint
CREATE TYPE "payment_method" AS ENUM('momo', 'airtel', 'bank', 'card', 'cash');--> statement-breakpoint
CREATE TYPE "role_slug" AS ENUM('ceo', 'system-admin', 'finance-manager', 'accountant', 'department-manager', 'department-staff', 'door-staff', 'auditor');--> statement-breakpoint
CREATE TYPE "platform_role" AS ENUM('platform-owner', 'platform-support');--> statement-breakpoint
CREATE TYPE "access_request_status" AS ENUM('pending', 'approved', 'rejected');--> statement-breakpoint
CREATE TYPE "digest" AS ENUM('off', 'daily', 'weekly');--> statement-breakpoint
CREATE TYPE "user_status" AS ENUM('active', 'invited', 'suspended');--> statement-breakpoint
CREATE TYPE "doc_type" AS ENUM('requisition', 'bill', 'invoice', 'rent-invoice', 'rent-payment', 'transaction', 'purchase-order', 'order', 'return', 'contract', 'payout', 'ticket', 'lease', 'sale', 'commission', 'stock-adjustment', 'event', 'maintenance');--> statement-breakpoint
CREATE TYPE "number_reset" AS ENUM('yearly', 'never');--> statement-breakpoint
CREATE TYPE "account_kind" AS ENUM('bank', 'momo', 'cash');--> statement-breakpoint
CREATE TYPE "bill_status" AS ENUM('draft', 'pending-approval', 'approved', 'paid', 'void');--> statement-breakpoint
CREATE TYPE "budget_status" AS ENUM('draft', 'approved');--> statement-breakpoint
CREATE TYPE "capture_source" AS ENUM('email', 'upload', 'manual');--> statement-breakpoint
CREATE TYPE "invoice_status" AS ENUM('draft', 'issued', 'paid', 'void');--> statement-breakpoint
CREATE TYPE "ledger_type" AS ENUM('income', 'expense', 'asset', 'liability', 'equity');--> statement-breakpoint
CREATE TYPE "month_close_status" AS ENUM('open', 'in-review', 'locked');--> statement-breakpoint
CREATE TYPE "reconciliation_status" AS ENUM('in-progress', 'reconciled');--> statement-breakpoint
CREATE TYPE "tx_direction" AS ENUM('in', 'out');--> statement-breakpoint
CREATE TYPE "tx_status" AS ENUM('cleared', 'pending', 'void');--> statement-breakpoint
CREATE TYPE "vat_code" AS ENUM('standard', 'zero', 'exempt');--> statement-breakpoint
CREATE TYPE "approval_decision" AS ENUM('pending', 'approved', 'rejected', 'changes-requested', 'skipped');--> statement-breakpoint
CREATE TYPE "approval_subject" AS ENUM('requisition', 'bill', 'payout', 'purchase-order', 'refund', 'stock-write-off', 'contract', 'price-change', 'tax-return', 'commission-adjustment');--> statement-breakpoint
CREATE TYPE "pay_method" AS ENUM('bank', 'momo', 'cash');--> statement-breakpoint
CREATE TYPE "proof_kind" AS ENUM('ebm', 'other');--> statement-breakpoint
CREATE TYPE "receipt_source" AS ENUM('scan', 'upload');--> statement-breakpoint
CREATE TYPE "receipt_status" AS ENUM('submitted', 'accepted', 'rejected');--> statement-breakpoint
CREATE TYPE "requisition_status" AS ENUM('draft', 'pending-approval', 'changes-requested', 'approved', 'rejected', 'paid', 'receipts-submitted', 'reconciled', 'cancelled');--> statement-breakpoint
CREATE TYPE "adjustment_status" AS ENUM('pending', 'approved', 'rejected');--> statement-breakpoint
CREATE TYPE "charge_to" AS ENUM('landlord', 'tenant', 'pec');--> statement-breakpoint
CREATE TYPE "commission_source" AS ENUM('rent', 'sale');--> statement-breakpoint
CREATE TYPE "commission_status" AS ENUM('earned', 'paid');--> statement-breakpoint
CREATE TYPE "deal_kind" AS ENUM('plot', 'house', 'apartment', 'commercial');--> statement-breakpoint
CREATE TYPE "deal_stage" AS ENUM('listed', 'offer', 'under-contract', 'completed', 'withdrawn');--> statement-breakpoint
CREATE TYPE "lease_status" AS ENUM('draft', 'active', 'ended', 'terminated');--> statement-breakpoint
CREATE TYPE "payout_status" AS ENUM('pending-approval', 'approved', 'rejected', 'paid');--> statement-breakpoint
CREATE TYPE "property_status" AS ENUM('active', 'archived');--> statement-breakpoint
CREATE TYPE "property_type" AS ENUM('apartments', 'houses', 'offices', 'commercial', 'mixed');--> statement-breakpoint
CREATE TYPE "rent_frequency" AS ENUM('monthly', 'quarterly', 'yearly');--> statement-breakpoint
CREATE TYPE "rent_invoice_kind" AS ENUM('rent', 'late-fee', 'deposit');--> statement-breakpoint
CREATE TYPE "tenant_kind" AS ENUM('person', 'company');--> statement-breakpoint
CREATE TYPE "maintenance_category" AS ENUM('plumbing', 'electrical', 'security', 'appliance', 'painting', 'doors', 'structural', 'cleaning', 'other');--> statement-breakpoint
CREATE TYPE "maintenance_priority" AS ENUM('low', 'medium', 'high', 'urgent');--> statement-breakpoint
CREATE TYPE "maintenance_status" AS ENUM('open', 'assigned', 'in-progress', 'done', 'cancelled');--> statement-breakpoint
CREATE TYPE "unit_hold" AS ENUM('maintenance', 'reserved');--> statement-breakpoint
CREATE TYPE "unit_type" AS ENUM('studio', '1-bed', '2-bed', '3-bed', 'house', 'office', 'shop');--> statement-breakpoint
CREATE TYPE "event_budget_category" AS ENUM('venue', 'production', 'marketing', 'staffing', 'catering', 'logistics', 'security');--> statement-breakpoint
CREATE TYPE "event_status" AS ENUM('planning', 'on-sale', 'completed', 'closed', 'postponed', 'cancelled');--> statement-breakpoint
CREATE TYPE "event_type" AS ENUM('concert', 'sport', 'gala', 'festival', 'corporate', 'conference');--> statement-breakpoint
CREATE TYPE "sale_channel" AS ENUM('box-office', 'online', 'momo-link', 'corporate', 'imported', 'comp');--> statement-breakpoint
CREATE TYPE "sale_status" AS ENUM('paid', 'pending', 'refunded');--> statement-breakpoint
CREATE TYPE "ticket_status" AS ENUM('valid', 'used', 'cancelled', 'refunded');--> statement-breakpoint
CREATE TYPE "adjust_mode" AS ENUM('remove', 'add', 'set');--> statement-breakpoint
CREATE TYPE "adjust_reason" AS ENUM('damaged', 'lost', 'expired', 'returned-to-supplier', 'found', 'customer-return', 'count', 'other');--> statement-breakpoint
CREATE TYPE "customer_kind" AS ENUM('person', 'company');--> statement-breakpoint
CREATE TYPE "item_condition" AS ENUM('like-new', 'opened', 'damaged');--> statement-breakpoint
CREATE TYPE "order_channel" AS ENUM('web', 'whatsapp', 'instagram', 'walk-in', 'phone');--> statement-breakpoint
CREATE TYPE "order_payment_method" AS ENUM('momo', 'airtel', 'bank', 'card', 'cash', 'cod', 'invoice');--> statement-breakpoint
CREATE TYPE "order_status" AS ENUM('draft', 'pending', 'confirmed', 'processing', 'dispatched', 'delivered', 'cancelled', 'returned');--> statement-breakpoint
CREATE TYPE "payment_status" AS ENUM('unpaid', 'paid', 'refunded', 'partially-refunded');--> statement-breakpoint
CREATE TYPE "po_status" AS ENUM('draft', 'pending-approval', 'sent', 'partially-received', 'received', 'cancelled');--> statement-breakpoint
CREATE TYPE "product_category" AS ENUM('electronics', 'home-kitchen', 'beauty', 'fashion', 'groceries');--> statement-breakpoint
CREATE TYPE "product_status" AS ENUM('active', 'archived');--> statement-breakpoint
CREATE TYPE "refund_type" AS ENUM('full', 'partial', 'store-credit');--> statement-breakpoint
CREATE TYPE "return_action" AS ENUM('restock', 'write-off');--> statement-breakpoint
CREATE TYPE "return_reason" AS ENUM('damaged', 'wrong-item', 'changed-mind', 'late-delivery', 'defective');--> statement-breakpoint
CREATE TYPE "return_status" AS ENUM('requested', 'approved', 'received', 'awaiting-approval', 'refunded', 'rejected');--> statement-breakpoint
CREATE TYPE "stock_adjustment_status" AS ENUM('posted', 'pending-approval', 'rejected', 'reversed');--> statement-breakpoint
CREATE TYPE "stock_reason" AS ENUM('opening', 'sale', 'receive', 'adjust', 'return', 'write-off', 'cancel');--> statement-breakpoint
CREATE TYPE "contract_category" AS ENUM('lease', 'landlord-management', 'supplier', 'event-venue', 'employment', 'service', 'sponsorship');--> statement-breakpoint
CREATE TYPE "contract_status" AS ENUM('draft', 'pending-approval', 'active', 'terminated');--> statement-breakpoint
CREATE TYPE "tax_frequency" AS ENUM('monthly', 'quarterly', 'yearly');--> statement-breakpoint
CREATE TYPE "tax_return_status" AS ENUM('draft', 'filed', 'paid');--> statement-breakpoint
CREATE TYPE "tax_type" AS ENUM('vat', 'paye', 'wht', 'cit', 'cit-prepayment', 'rssb');--> statement-breakpoint
CREATE TYPE "audit_action" AS ENUM('create', 'view', 'update', 'approve', 'reject', 'delete', 'login', 'export', 'sign-in-failed', 'permission-change', 'import', 'pay', 'transfer', 'post', 'file');--> statement-breakpoint
CREATE TYPE "audit_risk" AS ENUM('high', 'medium', 'low');--> statement-breakpoint
CREATE TYPE "document_folder" AS ENUM('contracts', 'receipts', 'invoices', 'property', 'events', 'tax', 'hr', 'company');--> statement-breakpoint
CREATE TYPE "notification_type" AS ENUM('approval', 'payment', 'overdue', 'reminder', 'system', 'mention', 'deadline', 'stock');--> statement-breakpoint
CREATE TYPE "import_status" AS ENUM('mapping', 'checked', 'running', 'done', 'failed', 'undone');--> statement-breakpoint
CREATE TYPE "import_type" AS ENUM('tenants', 'properties', 'products', 'customers', 'suppliers', 'opening-balances', 'transactions');--> statement-breakpoint
CREATE TABLE "platform"."companies" (
	"id" uuid PRIMARY KEY,
	"name" text NOT NULL,
	"slug" text NOT NULL UNIQUE,
	"status" "company_status" DEFAULT 'active'::"company_status" NOT NULL,
	"suspended_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "platform"."impersonations" (
	"id" uuid PRIMARY KEY,
	"platform_user_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"target_user_id" uuid NOT NULL,
	"reason" text NOT NULL,
	"read_only" boolean DEFAULT true NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "platform"."sessions" (
	"token_hash" text PRIMARY KEY,
	"platform_user_id" uuid NOT NULL,
	"mfa" text,
	"ip" text,
	"device" text,
	"created_at" timestamp with time zone NOT NULL,
	"last_seen_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "platform"."platform_users" (
	"id" uuid PRIMARY KEY,
	"email" text NOT NULL UNIQUE,
	"name" text NOT NULL,
	"role" "platform_role" NOT NULL,
	"password_hash" text,
	"totp_secret_enc" text,
	"totp_pending_secret_enc" text,
	"totp_confirmed_at" timestamp with time zone,
	"totp_last_step" integer,
	"backup_code_hashes" text[] DEFAULT '{}'::text[] NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"last_login_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "identity"."access_requests" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"user_id" uuid NOT NULL,
	"module" text NOT NULL,
	"message" text,
	"status" "access_request_status" DEFAULT 'pending'::"access_request_status" NOT NULL,
	"decided_by_id" uuid,
	"decided_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "identity"."backup_codes" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"user_id" uuid NOT NULL,
	"code_hash" text NOT NULL,
	"used_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "identity"."delegations" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"from_id" uuid NOT NULL,
	"to_id" uuid NOT NULL,
	"start" date NOT NULL,
	"end" date NOT NULL
);
--> statement-breakpoint
CREATE TABLE "identity"."drafts" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"user_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"key" text NOT NULL,
	"value" jsonb NOT NULL,
	CONSTRAINT "drafts_user_id_kind_key_unique" UNIQUE("user_id","kind","key")
);
--> statement-breakpoint
CREATE TABLE "identity"."login_events" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"user_id" uuid NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"ip" text,
	"device" text,
	"success" boolean NOT NULL
);
--> statement-breakpoint
CREATE TABLE "identity"."report_states" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"user_id" uuid NOT NULL,
	"report" text NOT NULL,
	"favourite" boolean DEFAULT false NOT NULL,
	"schedule" jsonb,
	"state" jsonb,
	CONSTRAINT "report_states_user_id_report_unique" UNIQUE("user_id","report")
);
--> statement-breakpoint
CREATE TABLE "identity"."role_versions" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"role_id" uuid NOT NULL,
	"role_version" integer NOT NULL,
	"grants" jsonb NOT NULL,
	"approval_limit" bigint,
	"note" text,
	CONSTRAINT "role_versions_role_id_role_version_unique" UNIQUE("role_id","role_version")
);
--> statement-breakpoint
CREATE TABLE "identity"."roles" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"slug" "role_slug" NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"approval_limit" bigint,
	"system" boolean DEFAULT true NOT NULL,
	"grants" jsonb DEFAULT '{}' NOT NULL,
	CONSTRAINT "roles_company_id_slug_unique" UNIQUE("company_id","slug")
);
--> statement-breakpoint
CREATE TABLE "identity"."sessions" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"user_id" uuid NOT NULL,
	"token_hash" text NOT NULL UNIQUE,
	"device" text,
	"browser" text,
	"os" text,
	"place" text,
	"ip" text,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"trusted" boolean DEFAULT false NOT NULL,
	"trusted_device_id" uuid,
	"mfa" text
);
--> statement-breakpoint
CREATE TABLE "identity"."totp_secrets" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"user_id" uuid NOT NULL UNIQUE,
	"secret_enc" text NOT NULL,
	"confirmed_at" timestamp with time zone,
	"pending_secret_enc" text,
	"last_used_step" integer
);
--> statement-breakpoint
CREATE TABLE "identity"."trusted_devices" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"user_id" uuid NOT NULL,
	"token_hash" text NOT NULL UNIQUE,
	"label" text,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "identity"."user_preferences" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"user_id" uuid NOT NULL UNIQUE,
	"digest" "digest" DEFAULT 'daily'::"digest" NOT NULL,
	"quiet_hours" jsonb,
	"display" jsonb NOT NULL,
	"out_of_office" jsonb,
	"password_changed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "identity"."users" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"slug" text NOT NULL,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"phone_enc" text,
	"phone_bidx" text,
	"role" "role_slug" NOT NULL,
	"department_id" "department",
	"title" text DEFAULT '' NOT NULL,
	"status" "user_status" DEFAULT 'invited'::"user_status" NOT NULL,
	"mfa" boolean DEFAULT false NOT NULL,
	"manager_id" uuid,
	"approval_limit" bigint,
	"access_ends_at" date,
	"last_login_at" timestamp with time zone,
	"invited_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"password_hash" text,
	"failed_logins" integer DEFAULT 0 NOT NULL,
	"locked_until" timestamp with time zone,
	CONSTRAINT "users_company_id_slug_unique" UNIQUE("company_id","slug")
);
--> statement-breakpoint
CREATE TABLE "org"."company_profile" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL UNIQUE,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"name" text NOT NULL,
	"tin" text NOT NULL,
	"fiscal_year_start" integer DEFAULT 1 NOT NULL,
	"address" text DEFAULT '' NOT NULL,
	"legal_name" text,
	"trading_name" text,
	"rdb_code" text,
	"vat_registered" boolean DEFAULT false NOT NULL,
	"vat_since" date,
	"email" text,
	"phone" text,
	"logo" text,
	"books_start" date,
	"taxes" jsonb
);
--> statement-breakpoint
CREATE TABLE "org"."departments" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"key" "department" NOT NULL,
	"name" text NOT NULL,
	"head_id" uuid,
	"code" text,
	"colour" text,
	"archived" boolean DEFAULT false NOT NULL,
	CONSTRAINT "departments_company_id_key_unique" UNIQUE("company_id","key")
);
--> statement-breakpoint
CREATE TABLE "org"."number_counters" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"doc_type" "doc_type" NOT NULL,
	"year" integer NOT NULL,
	"last" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "number_counters_company_id_doc_type_year_unique" UNIQUE("company_id","doc_type","year")
);
--> statement-breakpoint
CREATE TABLE "org"."number_formats" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"doc_type" "doc_type" NOT NULL,
	"label" text NOT NULL,
	"prefix" text NOT NULL,
	"sep" text DEFAULT '-' NOT NULL,
	"year" text DEFAULT 'YYYY' NOT NULL,
	"pad" integer NOT NULL,
	"reset" "number_reset" DEFAULT 'yearly'::"number_reset" NOT NULL,
	CONSTRAINT "number_formats_company_id_doc_type_unique" UNIQUE("company_id","doc_type")
);
--> statement-breakpoint
CREATE TABLE "org"."setup_state" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL UNIQUE,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"steps" jsonb DEFAULT '{}' NOT NULL,
	"completed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "org"."tax_rate_versions" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"effective_from" date NOT NULL,
	"rates" jsonb NOT NULL,
	"note" text,
	CONSTRAINT "tax_rate_versions_company_id_effective_from_unique" UNIQUE("company_id","effective_from")
);
--> statement-breakpoint
CREATE TABLE "finance"."account_balances" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"account_id" uuid NOT NULL UNIQUE,
	"balance" bigint DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "finance"."accounts" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"slug" text NOT NULL,
	"name" text NOT NULL,
	"kind" "account_kind" NOT NULL,
	"institution" text NOT NULL,
	"number_masked" text NOT NULL,
	"opening_balance" bigint DEFAULT 0 NOT NULL,
	"opening_date" date NOT NULL,
	"custodian_id" uuid,
	"ledger_account_id" uuid,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "accounts_company_id_slug_unique" UNIQUE("company_id","slug")
);
--> statement-breakpoint
CREATE TABLE "finance"."bank_statement_lines" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"account_id" uuid NOT NULL,
	"date" date NOT NULL,
	"amount" bigint NOT NULL,
	"description" text NOT NULL,
	"seq" integer DEFAULT 0 NOT NULL,
	"matched_transaction_id" uuid,
	CONSTRAINT "bank_statement_lines_account_id_date_amount_description_seq_unique" UNIQUE("account_id","date","amount","description","seq")
);
--> statement-breakpoint
CREATE TABLE "finance"."bill_lines" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"bill_id" uuid NOT NULL,
	"ledger_code" text NOT NULL,
	"description" text NOT NULL,
	"net" bigint NOT NULL,
	"vat" bigint DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "finance"."bills" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"ref" text NOT NULL,
	"supplier_name" text NOT NULL,
	"supplier_id" uuid,
	"supplier_ref" text,
	"department_id" "department" NOT NULL,
	"ledger_code" text NOT NULL,
	"description" text NOT NULL,
	"budget_category" text,
	"net" bigint NOT NULL,
	"vat" bigint DEFAULT 0 NOT NULL,
	"withholding" bigint DEFAULT 0 NOT NULL,
	"bill_date" date NOT NULL,
	"due_date" date NOT NULL,
	"status" "bill_status" DEFAULT 'draft'::"bill_status" NOT NULL,
	"source_type" text,
	"source_id" uuid,
	"ebm_number" text,
	"captured_from" "capture_source",
	"scheduled_for" date,
	"pay_from_account_id" uuid,
	"reject_reason" text,
	"paid_at" date,
	"transaction_id" uuid,
	CONSTRAINT "bills_company_id_ref_unique" UNIQUE("company_id","ref"),
	CONSTRAINT "bills_company_id_supplier_id_supplier_ref_unique" UNIQUE("company_id","supplier_id","supplier_ref")
);
--> statement-breakpoint
CREATE TABLE "finance"."budget_lines" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"budget_id" uuid NOT NULL,
	"ledger_code" text NOT NULL,
	"amount" bigint NOT NULL,
	CONSTRAINT "budget_lines_budget_id_ledger_code_unique" UNIQUE("budget_id","ledger_code")
);
--> statement-breakpoint
CREATE TABLE "finance"."budgets" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"fiscal_year" integer NOT NULL,
	"department_id" "department" NOT NULL,
	"status" "budget_status" DEFAULT 'draft'::"budget_status" NOT NULL,
	CONSTRAINT "budgets_company_id_fiscal_year_department_id_unique" UNIQUE("company_id","fiscal_year","department_id")
);
--> statement-breakpoint
CREATE TABLE "finance"."close_tasks" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"month_close_id" uuid NOT NULL,
	"key" text NOT NULL,
	"label" text NOT NULL,
	"done_by_id" uuid,
	"done_at" timestamp with time zone,
	CONSTRAINT "close_tasks_month_close_id_key_unique" UNIQUE("month_close_id","key")
);
--> statement-breakpoint
CREATE TABLE "finance"."invoice_lines" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"invoice_id" uuid NOT NULL,
	"description" text NOT NULL,
	"quantity" numeric(14,3) NOT NULL,
	"unit_price" bigint NOT NULL,
	"vat" "vat_code" DEFAULT 'standard'::"vat_code" NOT NULL
);
--> statement-breakpoint
CREATE TABLE "finance"."invoices" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"ref" text NOT NULL,
	"customer" jsonb NOT NULL,
	"department_id" "department" NOT NULL,
	"issue_date" date NOT NULL,
	"due_date" date NOT NULL,
	"status" "invoice_status" DEFAULT 'draft'::"invoice_status" NOT NULL,
	"ebm_number" text,
	"paid_at" date,
	"transaction_id" uuid,
	"sent_via" jsonb,
	"void_reason" text,
	CONSTRAINT "invoices_company_id_ref_unique" UNIQUE("company_id","ref"),
	CONSTRAINT "invoices_company_id_ebm_number_unique" UNIQUE("company_id","ebm_number")
);
--> statement-breakpoint
CREATE TABLE "finance"."journal_entries" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"ref" text NOT NULL,
	"date" date NOT NULL,
	"memo" text DEFAULT '' NOT NULL,
	"source_type" text,
	"source_id" uuid,
	"reverses_id" uuid UNIQUE,
	CONSTRAINT "journal_entries_company_id_ref_unique" UNIQUE("company_id","ref")
);
--> statement-breakpoint
CREATE TABLE "finance"."journal_lines" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"entry_id" uuid NOT NULL,
	"ledger_account_id" uuid NOT NULL,
	"department_id" "department",
	"party_id" uuid,
	"debit" bigint DEFAULT 0 NOT NULL,
	"credit" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "journal_lines_one_side" CHECK ("debit" >= 0 and "credit" >= 0 and ("debit" = 0) <> ("credit" = 0))
);
--> statement-breakpoint
CREATE TABLE "finance"."ledger_accounts" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"type" "ledger_type" NOT NULL,
	CONSTRAINT "ledger_accounts_company_id_code_unique" UNIQUE("company_id","code")
);
--> statement-breakpoint
CREATE TABLE "finance"."month_closes" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"period" text NOT NULL,
	"status" "month_close_status" DEFAULT 'open'::"month_close_status" NOT NULL,
	"locked_by_id" uuid,
	"locked_at" timestamp with time zone,
	"submitted_by_id" uuid,
	"reopen_reason" text,
	CONSTRAINT "month_closes_company_id_period_unique" UNIQUE("company_id","period")
);
--> statement-breakpoint
CREATE TABLE "finance"."reconciliations" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"account_id" uuid NOT NULL,
	"period" text NOT NULL,
	"statement_closing" bigint NOT NULL,
	"status" "reconciliation_status" DEFAULT 'in-progress'::"reconciliation_status" NOT NULL,
	"reconciled_by_id" uuid,
	CONSTRAINT "reconciliations_account_id_period_unique" UNIQUE("account_id","period")
);
--> statement-breakpoint
CREATE TABLE "finance"."transactions" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"ref" text NOT NULL,
	"date" date NOT NULL,
	"amount" bigint NOT NULL,
	"direction" "tx_direction" NOT NULL,
	"account_id" uuid NOT NULL,
	"ledger_code" text NOT NULL,
	"department_id" "department" NOT NULL,
	"method" "payment_method" NOT NULL,
	"description" text NOT NULL,
	"counterparty" text NOT NULL,
	"reference" text DEFAULT '' NOT NULL,
	"status" "tx_status" DEFAULT 'cleared'::"tx_status" NOT NULL,
	"source_type" text,
	"source_id" uuid,
	"transfer_id" uuid,
	"journal_entry_id" uuid,
	CONSTRAINT "transactions_company_id_ref_unique" UNIQUE("company_id","ref"),
	CONSTRAINT "transactions_amount_positive" CHECK ("amount" > 0)
);
--> statement-breakpoint
CREATE TABLE "operations"."approval_rule_versions" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"subject" "approval_subject" NOT NULL,
	"rule_version" integer NOT NULL,
	"published_at" timestamp with time zone NOT NULL,
	"published_by_id" uuid NOT NULL,
	"note" text NOT NULL,
	"changes" jsonb NOT NULL,
	"rules" jsonb NOT NULL,
	CONSTRAINT "approval_rule_versions_company_id_subject_rule_version_unique" UNIQUE("company_id","subject","rule_version")
);
--> statement-breakpoint
CREATE TABLE "operations"."approval_rules" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"subject" "approval_subject" NOT NULL,
	"order" integer NOT NULL,
	"name" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"fallback" boolean DEFAULT false NOT NULL,
	"conditions" jsonb DEFAULT '[]' NOT NULL,
	"steps" "role_slug"[] NOT NULL,
	"reminder_hours" integer NOT NULL,
	"escalate_hours" integer NOT NULL,
	"escalate_to" "role_slug" NOT NULL,
	"require_reject_comment" boolean DEFAULT true NOT NULL,
	"quotes_above" bigint,
	CONSTRAINT "approval_rules_company_id_subject_order_unique" UNIQUE("company_id","subject","order")
);
--> statement-breakpoint
CREATE TABLE "operations"."approval_steps" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"approval_id" uuid NOT NULL,
	"step" integer NOT NULL,
	"approver_role" "role_slug" NOT NULL,
	"approver_id" uuid,
	"decision" "approval_decision" DEFAULT 'pending'::"approval_decision" NOT NULL,
	"comment" text,
	"due_at" timestamp with time zone NOT NULL,
	"decided_at" timestamp with time zone,
	"delegate_of_id" uuid,
	CONSTRAINT "approval_steps_approval_id_step_unique" UNIQUE("approval_id","step")
);
--> statement-breakpoint
CREATE TABLE "operations"."approvals" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"subject_type" "approval_subject" NOT NULL,
	"subject_id" uuid NOT NULL,
	"subject_ref" text NOT NULL,
	"title" text NOT NULL,
	"amount" bigint NOT NULL,
	"department_id" "department" NOT NULL,
	"requester_id" uuid NOT NULL,
	"status" "approval_decision" DEFAULT 'pending'::"approval_decision" NOT NULL,
	"current_step" integer DEFAULT 1 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "operations"."receipts" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"requisition_id" uuid NOT NULL,
	"amount" bigint NOT NULL,
	"date" date NOT NULL,
	"vendor" text NOT NULL,
	"document_id" uuid,
	"status" "receipt_status" DEFAULT 'submitted'::"receipt_status" NOT NULL,
	"line" integer,
	"ebm_number" text,
	"text" jsonb,
	"tin" text,
	"vat" bigint,
	"source" "receipt_source",
	"read_confidence" numeric(4,3),
	"proof_kind" "proof_kind"
);
--> statement-breakpoint
CREATE TABLE "operations"."requisition_items" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"requisition_id" uuid NOT NULL,
	"line" integer NOT NULL,
	"description" text NOT NULL,
	"qty" integer NOT NULL,
	"unit_price" bigint NOT NULL,
	CONSTRAINT "requisition_items_requisition_id_line_unique" UNIQUE("requisition_id","line")
);
--> statement-breakpoint
CREATE TABLE "operations"."requisitions" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"ref" text NOT NULL,
	"title" text NOT NULL,
	"purpose" text NOT NULL,
	"department_id" "department" NOT NULL,
	"requester_id" uuid NOT NULL,
	"category" text NOT NULL,
	"payee" jsonb NOT NULL,
	"link_type" text,
	"link_id" uuid,
	"needed_by" date NOT NULL,
	"status" "requisition_status" DEFAULT 'draft'::"requisition_status" NOT NULL,
	"approved_amount" bigint,
	"payment" jsonb,
	"submitted_at" timestamp with time zone,
	"pay_method" "pay_method",
	"attachments" jsonb,
	"route" jsonb,
	"info_request" jsonb,
	"cash_return_declared" jsonb,
	"reconcile" jsonb,
	CONSTRAINT "requisitions_company_id_ref_unique" UNIQUE("company_id","ref")
);
--> statement-breakpoint
CREATE TABLE "real_estate"."commission_adjustments" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"commission_id" uuid NOT NULL,
	"amount" bigint NOT NULL,
	"reason" text NOT NULL,
	"requested_by_id" uuid NOT NULL,
	"status" "adjustment_status" DEFAULT 'pending'::"adjustment_status" NOT NULL
);
--> statement-breakpoint
CREATE TABLE "real_estate"."commission_rates" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"landlord_id" uuid,
	"property_id" uuid,
	"source" "commission_source" NOT NULL,
	"rate_bps" integer,
	"effective_from" date NOT NULL
);
--> statement-breakpoint
CREATE TABLE "real_estate"."commissions" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"ref" text NOT NULL,
	"landlord_id" uuid,
	"property_id" uuid,
	"source" "commission_source" NOT NULL,
	"source_id" uuid NOT NULL,
	"period" text NOT NULL,
	"basis" bigint NOT NULL,
	"rate_bps" integer NOT NULL,
	"amount" bigint NOT NULL,
	"status" "commission_status" DEFAULT 'earned'::"commission_status" NOT NULL,
	"received_at" date,
	"transaction_id" uuid,
	CONSTRAINT "commissions_company_id_ref_unique" UNIQUE("company_id","ref")
);
--> statement-breakpoint
CREATE TABLE "real_estate"."deal_payments" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"deal_id" uuid NOT NULL,
	"amount" bigint NOT NULL,
	"method" "payment_method" NOT NULL,
	"paid_at" timestamp with time zone NOT NULL,
	"reference" text NOT NULL,
	"transaction_id" uuid
);
--> statement-breakpoint
CREATE TABLE "real_estate"."deals" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"ref" text NOT NULL,
	"property_id" uuid,
	"title" text NOT NULL,
	"kind" "deal_kind" NOT NULL,
	"location" text NOT NULL,
	"upi" text,
	"size_sqm" integer,
	"seller" text NOT NULL,
	"photo" text,
	"stage" "deal_stage" DEFAULT 'listed'::"deal_stage" NOT NULL,
	"stage_entered_at" date NOT NULL,
	"price" bigint NOT NULL,
	"commission_bps" integer NOT NULL,
	"buyer" text,
	"buyer_contact" jsonb,
	"offer" jsonb,
	"agreed_price" bigint,
	"agreement_document" text,
	"paid" bigint DEFAULT 0 NOT NULL,
	"viewings" integer DEFAULT 0 NOT NULL,
	"owner_id" uuid NOT NULL,
	"expected_close_date" date NOT NULL,
	"closed_at" date,
	"title_transfer_on" date,
	"withdrawn_reason" text,
	CONSTRAINT "deals_company_id_ref_unique" UNIQUE("company_id","ref")
);
--> statement-breakpoint
CREATE TABLE "real_estate"."landlords" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"slug" text NOT NULL,
	"name" text NOT NULL,
	"contact" jsonb DEFAULT '{}' NOT NULL,
	"tin" text,
	"commission_bps" integer NOT NULL,
	"payment_day" integer NOT NULL,
	"bank" jsonb NOT NULL,
	CONSTRAINT "landlords_company_id_slug_unique" UNIQUE("company_id","slug")
);
--> statement-breakpoint
CREATE TABLE "real_estate"."leases" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"ref" text NOT NULL,
	"unit_id" uuid NOT NULL,
	"tenant_id" uuid NOT NULL,
	"start" date NOT NULL,
	"end" date NOT NULL,
	"rent" bigint NOT NULL,
	"frequency" "rent_frequency" NOT NULL,
	"deposit" bigint DEFAULT 0 NOT NULL,
	"due_day" integer NOT NULL,
	"status" "lease_status" DEFAULT 'draft'::"lease_status" NOT NULL,
	"renewal_of_id" uuid,
	"contract_id" uuid,
	"service_charge" bigint,
	"late_fee" jsonb,
	"renewal_reminder_days" integer,
	"notes" text,
	"move_in" jsonb,
	"notice" jsonb,
	"last_reminder_at" timestamp with time zone,
	CONSTRAINT "leases_company_id_ref_unique" UNIQUE("company_id","ref")
);
--> statement-breakpoint
CREATE TABLE "real_estate"."maintenance_tickets" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"ref" text NOT NULL,
	"property_id" uuid NOT NULL,
	"unit_id" uuid,
	"title" text NOT NULL,
	"description" text NOT NULL,
	"category" "maintenance_category",
	"priority" "maintenance_priority" NOT NULL,
	"status" "maintenance_status" DEFAULT 'open'::"maintenance_status" NOT NULL,
	"assignee_id" uuid,
	"vendor" text,
	"est_cost" bigint,
	"cost" bigint,
	"charge_to" "charge_to",
	"due_at" date,
	"reported_by" text,
	"photos" text[],
	"requisition_id" uuid,
	"bill_id" uuid,
	"undo" jsonb,
	"reported_at" timestamp with time zone NOT NULL,
	"resolved_at" timestamp with time zone,
	CONSTRAINT "maintenance_tickets_company_id_ref_unique" UNIQUE("company_id","ref")
);
--> statement-breakpoint
CREATE TABLE "real_estate"."payouts" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"ref" text NOT NULL,
	"landlord_id" uuid NOT NULL,
	"period" text NOT NULL,
	"gross" bigint NOT NULL,
	"commission" bigint NOT NULL,
	"deductions" bigint NOT NULL,
	"net" bigint NOT NULL,
	"carried" bigint,
	"status" "payout_status" DEFAULT 'pending-approval'::"payout_status" NOT NULL,
	"method" text,
	"note" text,
	"paid_at" timestamp with time zone,
	"transaction_id" uuid,
	CONSTRAINT "payouts_company_id_ref_unique" UNIQUE("company_id","ref")
);
--> statement-breakpoint
CREATE TABLE "real_estate"."properties" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"slug" text NOT NULL,
	"name" text NOT NULL,
	"landlord_id" uuid NOT NULL,
	"department_id" "department" DEFAULT 'real-estate'::"department" NOT NULL,
	"type" "property_type" NOT NULL,
	"neighbourhood" text NOT NULL,
	"address" text NOT NULL,
	"district" text NOT NULL,
	"sector" text,
	"upi" text,
	"amenities" text[],
	"commission_bps" integer,
	"description" text DEFAULT '' NOT NULL,
	"photos" text[] DEFAULT '{}'::text[] NOT NULL,
	"sale_price" bigint,
	"status" "property_status" DEFAULT 'active'::"property_status" NOT NULL,
	CONSTRAINT "properties_company_id_slug_unique" UNIQUE("company_id","slug")
);
--> statement-breakpoint
CREATE TABLE "real_estate"."rent_invoices" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"ref" text NOT NULL,
	"lease_id" uuid NOT NULL,
	"period" text NOT NULL,
	"amount" bigint NOT NULL,
	"due_date" date NOT NULL,
	"kind" "rent_invoice_kind" NOT NULL,
	"cancelled_at" timestamp with time zone,
	CONSTRAINT "rent_invoices_company_id_ref_unique" UNIQUE("company_id","ref"),
	CONSTRAINT "rent_invoices_lease_id_period_kind_unique" UNIQUE("lease_id","period","kind")
);
--> statement-breakpoint
CREATE TABLE "real_estate"."rent_payments" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"ref" text NOT NULL,
	"lease_id" uuid NOT NULL,
	"rent_invoice_id" uuid NOT NULL,
	"amount" bigint NOT NULL,
	"method" "payment_method" NOT NULL,
	"paid_at" timestamp with time zone NOT NULL,
	"reference" text NOT NULL,
	"transaction_id" uuid,
	"payer_phone" text,
	"note" text,
	"reversed_at" timestamp with time zone,
	"reverse_reason" text,
	CONSTRAINT "rent_payments_company_id_ref_rent_invoice_id_unique" UNIQUE("company_id","ref","rent_invoice_id")
);
--> statement-breakpoint
CREATE TABLE "real_estate"."tenants" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"slug" text NOT NULL,
	"name" text NOT NULL,
	"kind" "tenant_kind" NOT NULL,
	"email" text,
	"phone_enc" text,
	"phone_bidx" text,
	"id_number_enc" text,
	"id_number_bidx" text,
	"tin" text,
	CONSTRAINT "tenants_company_id_slug_unique" UNIQUE("company_id","slug")
);
--> statement-breakpoint
CREATE TABLE "real_estate"."units" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"property_id" uuid NOT NULL,
	"label" text NOT NULL,
	"type" "unit_type" NOT NULL,
	"floor" integer NOT NULL,
	"size_sqm" integer NOT NULL,
	"rent" bigint NOT NULL,
	"hold" "unit_hold",
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "events"."check_ins" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"ticket_id" uuid NOT NULL,
	"event_id" uuid NOT NULL,
	"at" timestamp with time zone NOT NULL,
	"gate" text NOT NULL,
	"device_id" text NOT NULL,
	"staff_id" uuid NOT NULL,
	"offline_synced" boolean DEFAULT false NOT NULL,
	"conflict" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE "events"."event_budget_lines" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"event_id" uuid NOT NULL,
	"category" "event_budget_category" NOT NULL,
	"budgeted" bigint NOT NULL,
	CONSTRAINT "event_budget_lines_event_id_category_unique" UNIQUE("event_id","category")
);
--> statement-breakpoint
CREATE TABLE "events"."event_tasks" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"event_id" uuid NOT NULL,
	"title" text NOT NULL,
	"assignee_id" uuid NOT NULL,
	"due" date NOT NULL,
	"done_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "events"."events" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"slug" text NOT NULL,
	"ref" text,
	"name" text NOT NULL,
	"type" "event_type" NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"venue" text NOT NULL,
	"venue_id" uuid,
	"department_id" "department" DEFAULT 'events'::"department" NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"organizer_id" uuid NOT NULL,
	"team" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"capacity" integer NOT NULL,
	"expected_attendance" integer NOT NULL,
	"status" "event_status" DEFAULT 'planning'::"event_status" NOT NULL,
	"poster" text DEFAULT '' NOT NULL,
	"gates" text[],
	"doors_opened_at" timestamp with time zone,
	"checkout" jsonb,
	"other_income" jsonb,
	"lessons" jsonb,
	"closed_at" timestamp with time zone,
	"closed_by" uuid,
	"close_reason" text,
	"postponed_from" timestamp with time zone,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "events_company_id_slug_unique" UNIQUE("company_id","slug"),
	CONSTRAINT "events_company_id_ref_unique" UNIQUE("company_id","ref")
);
--> statement-breakpoint
CREATE TABLE "events"."ticket_sales" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"ref" text NOT NULL,
	"event_id" uuid NOT NULL,
	"ticket_type_id" uuid NOT NULL,
	"qty" integer NOT NULL,
	"total" bigint NOT NULL,
	"method" "payment_method" NOT NULL,
	"channel" "sale_channel" NOT NULL,
	"order_ref" text,
	"reference" text,
	"account_id" uuid,
	"note" text,
	"buyer_name" text NOT NULL,
	"buyer_phone" text,
	"sold_at" timestamp with time zone NOT NULL,
	"seller_id" uuid,
	"status" "sale_status" NOT NULL,
	"refunded_at" timestamp with time zone,
	"transaction_id" uuid,
	CONSTRAINT "ticket_sales_company_id_ref_unique" UNIQUE("company_id","ref")
);
--> statement-breakpoint
CREATE TABLE "events"."ticket_types" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"event_id" uuid NOT NULL,
	"name" text NOT NULL,
	"price" bigint NOT NULL,
	"quantity" integer NOT NULL,
	"sales_start" date NOT NULL,
	"sales_end" date NOT NULL,
	"perks" text,
	"description" text,
	"max_per_order" integer,
	"invite_only" boolean DEFAULT false NOT NULL,
	"gate" text,
	"paused" boolean DEFAULT false NOT NULL,
	"sort" integer,
	CONSTRAINT "ticket_types_event_id_name_unique" UNIQUE("event_id","name")
);
--> statement-breakpoint
CREATE TABLE "events"."tickets" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"code" text NOT NULL,
	"sale_id" uuid NOT NULL,
	"ticket_type_id" uuid NOT NULL,
	"event_id" uuid NOT NULL,
	"holder" text NOT NULL,
	"status" "ticket_status" DEFAULT 'valid'::"ticket_status" NOT NULL,
	CONSTRAINT "tickets_company_id_code_unique" UNIQUE("company_id","code")
);
--> statement-breakpoint
CREATE TABLE "events"."venues" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"name" text NOT NULL,
	"address" text,
	"capacity" integer,
	"gates" text[],
	CONSTRAINT "venues_company_id_name_unique" UNIQUE("company_id","name")
);
--> statement-breakpoint
CREATE TABLE "ecommerce"."customers" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"slug" text NOT NULL,
	"name" text NOT NULL,
	"kind" "customer_kind" NOT NULL,
	"email" text,
	"phone_enc" text,
	"phone_bidx" text,
	"tin" text,
	"address" text DEFAULT '' NOT NULL,
	"prefers" "payment_method",
	CONSTRAINT "customers_company_id_slug_unique" UNIQUE("company_id","slug")
);
--> statement-breakpoint
CREATE TABLE "ecommerce"."order_lines" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"order_id" uuid NOT NULL,
	"variant_id" uuid NOT NULL,
	"qty" integer NOT NULL,
	"unit_price" bigint NOT NULL,
	"discount" bigint DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ecommerce"."orders" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"ref" text NOT NULL,
	"customer_id" uuid,
	"delivery_fee" bigint DEFAULT 0 NOT NULL,
	"discount" bigint DEFAULT 0 NOT NULL,
	"status" "order_status" DEFAULT 'draft'::"order_status" NOT NULL,
	"payment_status" "payment_status" DEFAULT 'unpaid'::"payment_status" NOT NULL,
	"payment_method" "order_payment_method" DEFAULT 'momo'::"order_payment_method" NOT NULL,
	"channel" "order_channel" DEFAULT 'phone'::"order_channel" NOT NULL,
	"delivery_area" text DEFAULT '' NOT NULL,
	"rider_name" text,
	"placed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"paid_at" timestamp with time zone,
	"delivered_at" timestamp with time zone,
	"transaction_id" uuid,
	"invoice_id" uuid,
	"reserved" boolean DEFAULT true NOT NULL,
	"confirmed_at" timestamp with time zone,
	"packed_at" timestamp with time zone,
	"dispatched_at" timestamp with time zone,
	"eta" text,
	"was_eta" text,
	"delay_note" text,
	"pickup" boolean DEFAULT false NOT NULL,
	"address" text,
	"slot" text,
	"note" text,
	"rider_note" text,
	"payment_ref" text,
	"payer_phone" text,
	"discount_reason" text,
	"sms_confirm" boolean DEFAULT false NOT NULL,
	"undo" jsonb,
	CONSTRAINT "orders_company_id_ref_unique" UNIQUE("company_id","ref")
);
--> statement-breakpoint
CREATE TABLE "ecommerce"."products" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"sku" text NOT NULL,
	"category" "product_category" NOT NULL,
	"supplier_id" uuid NOT NULL,
	"cost" bigint NOT NULL,
	"price" bigint NOT NULL,
	"image" text DEFAULT '' NOT NULL,
	"low_stock_at" integer DEFAULT 0 NOT NULL,
	"max_stock" integer,
	"barcode" text,
	"pending_price" bigint,
	"status" "product_status" DEFAULT 'active'::"product_status" NOT NULL,
	"allow_negative_stock" boolean DEFAULT false NOT NULL,
	"undo" jsonb,
	CONSTRAINT "products_company_id_sku_unique" UNIQUE("company_id","sku"),
	CONSTRAINT "products_company_id_slug_unique" UNIQUE("company_id","slug"),
	CONSTRAINT "products_company_id_barcode_unique" UNIQUE("company_id","barcode")
);
--> statement-breakpoint
CREATE TABLE "ecommerce"."purchase_order_lines" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"purchase_order_id" uuid NOT NULL,
	"variant_id" uuid NOT NULL,
	"qty" integer NOT NULL,
	"unit_cost" bigint NOT NULL,
	"received_qty" integer DEFAULT 0 NOT NULL,
	"damaged_qty" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ecommerce"."purchase_orders" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"ref" text NOT NULL,
	"supplier_id" uuid NOT NULL,
	"status" "po_status" DEFAULT 'draft'::"po_status" NOT NULL,
	"ordered_at" date NOT NULL,
	"expected_at" date NOT NULL,
	"received_at" date,
	"bill_id" uuid,
	"approved_at" timestamp with time zone,
	"approved_by_id" uuid,
	"sent_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"back_order" boolean DEFAULT true NOT NULL,
	CONSTRAINT "purchase_orders_company_id_ref_unique" UNIQUE("company_id","ref")
);
--> statement-breakpoint
CREATE TABLE "ecommerce"."return_lines" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"return_id" uuid NOT NULL,
	"order_line_id" uuid NOT NULL,
	"qty" integer NOT NULL,
	"condition" "item_condition",
	"action" "return_action",
	"refund" bigint
);
--> statement-breakpoint
CREATE TABLE "ecommerce"."returns" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"ref" text NOT NULL,
	"order_id" uuid NOT NULL,
	"reason" "return_reason" NOT NULL,
	"status" "return_status" DEFAULT 'requested'::"return_status" NOT NULL,
	"refund_amount" bigint NOT NULL,
	"restock" boolean DEFAULT false NOT NULL,
	"requested_at" timestamp with time zone NOT NULL,
	"refunded_at" timestamp with time zone,
	"note" text,
	"approved_at" timestamp with time zone,
	"received_at" timestamp with time zone,
	"received_by" text,
	"refund_type" "refund_type",
	"refund_method" "payment_method",
	"refund_to" text,
	"refund_delivery" boolean,
	"reject_reason" text,
	CONSTRAINT "returns_company_id_ref_unique" UNIQUE("company_id","ref")
);
--> statement-breakpoint
CREATE TABLE "ecommerce"."stock_adjustments" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"ref" text NOT NULL,
	"variant_id" uuid NOT NULL,
	"mode" "adjust_mode" NOT NULL,
	"delta" integer NOT NULL,
	"reason" "adjust_reason" NOT NULL,
	"note" text,
	"cost" bigint DEFAULT 0 NOT NULL,
	"status" "stock_adjustment_status" NOT NULL,
	"has_photo" boolean DEFAULT false NOT NULL,
	CONSTRAINT "stock_adjustments_company_id_ref_unique" UNIQUE("company_id","ref")
);
--> statement-breakpoint
CREATE TABLE "ecommerce"."stock_movements" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"variant_id" uuid NOT NULL,
	"qty" integer NOT NULL,
	"reason" "stock_reason" NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"source_type" text,
	"source_id" uuid,
	"by_id" uuid,
	"note" text
);
--> statement-breakpoint
CREATE TABLE "ecommerce"."suppliers" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"slug" text NOT NULL,
	"name" text NOT NULL,
	"contact" jsonb DEFAULT '{}' NOT NULL,
	"tin" text NOT NULL,
	"payment_terms_days" integer NOT NULL,
	"lead_time_days" integer,
	CONSTRAINT "suppliers_company_id_slug_unique" UNIQUE("company_id","slug"),
	CONSTRAINT "suppliers_company_id_tin_unique" UNIQUE("company_id","tin")
);
--> statement-breakpoint
CREATE TABLE "ecommerce"."variants" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"product_id" uuid NOT NULL,
	"sku" text NOT NULL,
	"options" jsonb DEFAULT '{}' NOT NULL,
	"price" bigint,
	CONSTRAINT "variants_company_id_sku_unique" UNIQUE("company_id","sku")
);
--> statement-breakpoint
CREATE TABLE "compliance"."contract_versions" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"contract_id" uuid NOT NULL,
	"contract_version" integer NOT NULL,
	"snapshot" jsonb NOT NULL,
	"document_id" uuid,
	"note" text,
	CONSTRAINT "contract_versions_contract_id_contract_version_unique" UNIQUE("contract_id","contract_version")
);
--> statement-breakpoint
CREATE TABLE "compliance"."contracts" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"ref" text NOT NULL,
	"title" text NOT NULL,
	"category" "contract_category" NOT NULL,
	"parties" jsonb NOT NULL,
	"department_id" "department" NOT NULL,
	"owner_id" uuid NOT NULL,
	"start" date NOT NULL,
	"end" date,
	"renewal_date" date,
	"notice_days" integer DEFAULT 0 NOT NULL,
	"value" bigint DEFAULT 0 NOT NULL,
	"payment_terms" text DEFAULT '' NOT NULL,
	"status" "contract_status" DEFAULT 'draft'::"contract_status" NOT NULL,
	"confidential" boolean DEFAULT false NOT NULL,
	"archived_at" timestamp with time zone,
	"ending_reason" text,
	"ending_decided_at" date,
	"renewal_of_id" uuid,
	"renewed_by_id" uuid,
	"auto_renew" boolean DEFAULT false NOT NULL,
	"scope" text,
	CONSTRAINT "contracts_company_id_ref_unique" UNIQUE("company_id","ref")
);
--> statement-breakpoint
CREATE TABLE "compliance"."payroll_lines" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"period" text NOT NULL,
	"user_id" uuid NOT NULL,
	"department_id" "department" NOT NULL,
	"basic" bigint NOT NULL,
	"allowances" bigint DEFAULT 0 NOT NULL,
	"rssb_number" text,
	CONSTRAINT "payroll_lines_company_id_period_user_id_unique" UNIQUE("company_id","period","user_id")
);
--> statement-breakpoint
CREATE TABLE "compliance"."tax_obligations" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"type" "tax_type" NOT NULL,
	"name" text NOT NULL,
	"rate_bps" integer,
	"frequency" "tax_frequency" NOT NULL,
	"due_day" integer NOT NULL,
	"applies_to" text NOT NULL,
	CONSTRAINT "tax_obligations_company_id_type_unique" UNIQUE("company_id","type")
);
--> statement-breakpoint
CREATE TABLE "compliance"."tax_returns" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"ref" text NOT NULL,
	"type" "tax_type" NOT NULL,
	"period" text NOT NULL,
	"due_date" date NOT NULL,
	"status" "tax_return_status" DEFAULT 'draft'::"tax_return_status" NOT NULL,
	"filed_amount" bigint,
	"filed_at" date,
	"paid_at" date,
	"acknowledgement" text,
	"transaction_id" uuid,
	"ready_at" date,
	"note" text,
	CONSTRAINT "tax_returns_company_id_ref_unique" UNIQUE("company_id","ref"),
	CONSTRAINT "tax_returns_company_id_type_period_unique" UNIQUE("company_id","type","period")
);
--> statement-breakpoint
CREATE TABLE "compliance"."wht_certificates" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"ref" text NOT NULL,
	"bill_id" uuid NOT NULL UNIQUE,
	"supplier_name" text NOT NULL,
	"period" text NOT NULL,
	"base" bigint NOT NULL,
	"amount" bigint NOT NULL,
	"issued_at" date NOT NULL,
	CONSTRAINT "wht_certificates_company_id_ref_unique" UNIQUE("company_id","ref")
);
--> statement-breakpoint
CREATE TABLE "records"."audit_events" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"actor_id" uuid,
	"action" "audit_action" NOT NULL,
	"entity_type" text NOT NULL,
	"entity_id" text NOT NULL,
	"entity_ref" text NOT NULL,
	"summary" text NOT NULL,
	"diff" jsonb,
	"before" jsonb,
	"after" jsonb,
	"reason" text,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"ip" text,
	"module" text NOT NULL,
	"risk" "audit_risk" NOT NULL,
	"device" text,
	"city" text,
	"session_id" uuid,
	"on_behalf_of_id" uuid,
	"affects" uuid[],
	"seq" bigint NOT NULL,
	"prev_hash" text NOT NULL,
	"hash" text NOT NULL,
	CONSTRAINT "audit_events_company_id_seq_unique" UNIQUE("company_id","seq")
);
--> statement-breakpoint
CREATE TABLE "records"."comments" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"entity_type" text NOT NULL,
	"entity_id" uuid NOT NULL,
	"author_id" uuid NOT NULL,
	"text" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "records"."document_links" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"document_id" uuid NOT NULL,
	"entity_type" text NOT NULL,
	"entity_id" uuid NOT NULL,
	CONSTRAINT "document_links_document_id_entity_type_entity_id_unique" UNIQUE("document_id","entity_type","entity_id")
);
--> statement-breakpoint
CREATE TABLE "records"."documents" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"name" text NOT NULL,
	"folder" "document_folder" NOT NULL,
	"mime" text NOT NULL,
	"size_bytes" integer NOT NULL,
	"doc_version" integer DEFAULT 1 NOT NULL,
	"uploader_id" uuid NOT NULL,
	"uploaded_at" timestamp with time zone DEFAULT now() NOT NULL,
	"locked" boolean DEFAULT false NOT NULL,
	"confidential" boolean DEFAULT false NOT NULL,
	"tags" text[],
	"storage_key" text NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "documents_company_id_folder_name_doc_version_unique" UNIQUE("company_id","folder","name","doc_version")
);
--> statement-breakpoint
CREATE TABLE "records"."notification_prefs" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"user_id" uuid NOT NULL,
	"event" text NOT NULL,
	"in_app" boolean NOT NULL,
	"email" boolean NOT NULL,
	"sms" boolean NOT NULL,
	CONSTRAINT "notification_prefs_user_id_event_unique" UNIQUE("user_id","event")
);
--> statement-breakpoint
CREATE TABLE "records"."notifications" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"user_id" uuid NOT NULL,
	"type" "notification_type" NOT NULL,
	"module" text NOT NULL,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"href" text NOT NULL,
	"read_at" timestamp with time zone,
	"snoozed_until" timestamp with time zone,
	"done_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "infra"."idempotency_records" (
	"key" text PRIMARY KEY,
	"owner" text,
	"fingerprint" text NOT NULL,
	"response" jsonb,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "infra"."import_jobs" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"type" "import_type" NOT NULL,
	"file_name" text NOT NULL,
	"storage_key" text,
	"row_count" integer DEFAULT 0 NOT NULL,
	"mapping" jsonb DEFAULT '{}' NOT NULL,
	"results" jsonb,
	"previous" jsonb,
	"by_id" uuid NOT NULL,
	"undo_until" timestamp with time zone,
	"status" "import_status" DEFAULT 'mapping'::"import_status" NOT NULL,
	"headers" jsonb,
	"created" jsonb,
	"kept" jsonb,
	"error" text,
	"undone_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "infra"."import_rows" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"import_job_id" uuid NOT NULL,
	"row" integer NOT NULL,
	"data" jsonb NOT NULL,
	"issues" jsonb,
	"created_type" text,
	"created_entity_id" uuid,
	CONSTRAINT "import_rows_import_job_id_row_unique" UNIQUE("import_job_id","row")
);
--> statement-breakpoint
CREATE TABLE "infra"."job_locks" (
	"name" text PRIMARY KEY,
	"owner" text NOT NULL,
	"until" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "infra"."search_index" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"entity_type" text NOT NULL,
	"entity_id" uuid NOT NULL,
	"title" text NOT NULL,
	"body" text DEFAULT '' NOT NULL,
	"href" text NOT NULL,
	"module" text NOT NULL,
	"department_id" text,
	CONSTRAINT "search_index_company_id_entity_type_entity_id_unique" UNIQUE("company_id","entity_type","entity_id")
);
--> statement-breakpoint
CREATE INDEX "impersonations_platform_user_id_index" ON "platform"."impersonations" ("platform_user_id");--> statement-breakpoint
CREATE INDEX "impersonations_company_id_started_at_index" ON "platform"."impersonations" ("company_id","started_at");--> statement-breakpoint
CREATE INDEX "sessions_platform_user_id_index" ON "platform"."sessions" ("platform_user_id");--> statement-breakpoint
CREATE INDEX "access_requests_company_id_status_created_at_index" ON "identity"."access_requests" ("company_id","status","created_at");--> statement-breakpoint
CREATE INDEX "access_requests_user_id_index" ON "identity"."access_requests" ("user_id");--> statement-breakpoint
CREATE INDEX "access_requests_decided_by_id_index" ON "identity"."access_requests" ("decided_by_id");--> statement-breakpoint
CREATE INDEX "backup_codes_company_id_created_at_index" ON "identity"."backup_codes" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "backup_codes_user_id_index" ON "identity"."backup_codes" ("user_id");--> statement-breakpoint
CREATE INDEX "delegations_company_id_created_at_index" ON "identity"."delegations" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "delegations_from_id_index" ON "identity"."delegations" ("from_id");--> statement-breakpoint
CREATE INDEX "delegations_to_id_index" ON "identity"."delegations" ("to_id");--> statement-breakpoint
CREATE INDEX "drafts_company_id_created_at_index" ON "identity"."drafts" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "drafts_user_id_index" ON "identity"."drafts" ("user_id");--> statement-breakpoint
CREATE INDEX "login_events_company_id_created_at_index" ON "identity"."login_events" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "login_events_user_id_index" ON "identity"."login_events" ("user_id");--> statement-breakpoint
CREATE INDEX "login_events_user_id_at_index" ON "identity"."login_events" ("user_id","at");--> statement-breakpoint
CREATE INDEX "report_states_company_id_created_at_index" ON "identity"."report_states" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "report_states_user_id_index" ON "identity"."report_states" ("user_id");--> statement-breakpoint
CREATE INDEX "role_versions_company_id_created_at_index" ON "identity"."role_versions" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "role_versions_role_id_index" ON "identity"."role_versions" ("role_id");--> statement-breakpoint
CREATE INDEX "roles_company_id_created_at_index" ON "identity"."roles" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "sessions_company_id_created_at_index" ON "identity"."sessions" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "sessions_user_id_index" ON "identity"."sessions" ("user_id");--> statement-breakpoint
CREATE INDEX "sessions_trusted_device_id_index" ON "identity"."sessions" ("trusted_device_id");--> statement-breakpoint
CREATE INDEX "totp_secrets_company_id_created_at_index" ON "identity"."totp_secrets" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "totp_secrets_user_id_index" ON "identity"."totp_secrets" ("user_id");--> statement-breakpoint
CREATE INDEX "trusted_devices_company_id_created_at_index" ON "identity"."trusted_devices" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "trusted_devices_user_id_index" ON "identity"."trusted_devices" ("user_id");--> statement-breakpoint
CREATE INDEX "user_preferences_company_id_created_at_index" ON "identity"."user_preferences" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "user_preferences_user_id_index" ON "identity"."user_preferences" ("user_id");--> statement-breakpoint
CREATE INDEX "users_company_id_status_created_at_index" ON "identity"."users" ("company_id","status","created_at");--> statement-breakpoint
CREATE INDEX "users_department_id_index" ON "identity"."users" ("department_id");--> statement-breakpoint
CREATE INDEX "users_manager_id_index" ON "identity"."users" ("manager_id");--> statement-breakpoint
CREATE UNIQUE INDEX "users_email_lower_idx" ON "identity"."users" (lower("email"));--> statement-breakpoint
CREATE INDEX "company_profile_company_id_created_at_index" ON "org"."company_profile" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "departments_company_id_created_at_index" ON "org"."departments" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "departments_head_id_index" ON "org"."departments" ("head_id");--> statement-breakpoint
CREATE INDEX "number_counters_company_id_created_at_index" ON "org"."number_counters" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "number_formats_company_id_created_at_index" ON "org"."number_formats" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "setup_state_company_id_created_at_index" ON "org"."setup_state" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "tax_rate_versions_company_id_created_at_index" ON "org"."tax_rate_versions" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "account_balances_company_id_created_at_index" ON "finance"."account_balances" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "account_balances_account_id_index" ON "finance"."account_balances" ("account_id");--> statement-breakpoint
CREATE INDEX "accounts_company_id_created_at_index" ON "finance"."accounts" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "accounts_custodian_id_index" ON "finance"."accounts" ("custodian_id");--> statement-breakpoint
CREATE INDEX "accounts_ledger_account_id_index" ON "finance"."accounts" ("ledger_account_id");--> statement-breakpoint
CREATE INDEX "bank_statement_lines_company_id_created_at_index" ON "finance"."bank_statement_lines" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "bank_statement_lines_account_id_index" ON "finance"."bank_statement_lines" ("account_id");--> statement-breakpoint
CREATE INDEX "bank_statement_lines_matched_transaction_id_index" ON "finance"."bank_statement_lines" ("matched_transaction_id");--> statement-breakpoint
CREATE INDEX "bill_lines_company_id_created_at_index" ON "finance"."bill_lines" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "bill_lines_bill_id_index" ON "finance"."bill_lines" ("bill_id");--> statement-breakpoint
CREATE INDEX "bills_company_id_status_created_at_index" ON "finance"."bills" ("company_id","status","created_at");--> statement-breakpoint
CREATE INDEX "bills_supplier_id_index" ON "finance"."bills" ("supplier_id");--> statement-breakpoint
CREATE INDEX "bills_department_id_index" ON "finance"."bills" ("department_id");--> statement-breakpoint
CREATE INDEX "bills_source_id_index" ON "finance"."bills" ("source_id");--> statement-breakpoint
CREATE INDEX "bills_pay_from_account_id_index" ON "finance"."bills" ("pay_from_account_id");--> statement-breakpoint
CREATE INDEX "bills_transaction_id_index" ON "finance"."bills" ("transaction_id");--> statement-breakpoint
CREATE INDEX "bills_company_id_due_date_index" ON "finance"."bills" ("company_id","due_date") WHERE status = 'approved';--> statement-breakpoint
CREATE INDEX "budget_lines_company_id_created_at_index" ON "finance"."budget_lines" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "budget_lines_budget_id_index" ON "finance"."budget_lines" ("budget_id");--> statement-breakpoint
CREATE INDEX "budgets_company_id_status_created_at_index" ON "finance"."budgets" ("company_id","status","created_at");--> statement-breakpoint
CREATE INDEX "budgets_department_id_index" ON "finance"."budgets" ("department_id");--> statement-breakpoint
CREATE INDEX "close_tasks_company_id_created_at_index" ON "finance"."close_tasks" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "close_tasks_month_close_id_index" ON "finance"."close_tasks" ("month_close_id");--> statement-breakpoint
CREATE INDEX "close_tasks_done_by_id_index" ON "finance"."close_tasks" ("done_by_id");--> statement-breakpoint
CREATE INDEX "invoice_lines_company_id_created_at_index" ON "finance"."invoice_lines" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "invoice_lines_invoice_id_index" ON "finance"."invoice_lines" ("invoice_id");--> statement-breakpoint
CREATE INDEX "invoices_company_id_status_created_at_index" ON "finance"."invoices" ("company_id","status","created_at");--> statement-breakpoint
CREATE INDEX "invoices_department_id_index" ON "finance"."invoices" ("department_id");--> statement-breakpoint
CREATE INDEX "invoices_transaction_id_index" ON "finance"."invoices" ("transaction_id");--> statement-breakpoint
CREATE INDEX "invoices_company_id_due_date_index" ON "finance"."invoices" ("company_id","due_date") WHERE status = 'issued';--> statement-breakpoint
CREATE INDEX "journal_entries_company_id_created_at_index" ON "finance"."journal_entries" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "journal_entries_source_id_index" ON "finance"."journal_entries" ("source_id");--> statement-breakpoint
CREATE INDEX "journal_entries_reverses_id_index" ON "finance"."journal_entries" ("reverses_id");--> statement-breakpoint
CREATE INDEX "journal_entries_company_id_date_index" ON "finance"."journal_entries" ("company_id","date");--> statement-breakpoint
CREATE INDEX "journal_lines_company_id_created_at_index" ON "finance"."journal_lines" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "journal_lines_entry_id_index" ON "finance"."journal_lines" ("entry_id");--> statement-breakpoint
CREATE INDEX "journal_lines_ledger_account_id_index" ON "finance"."journal_lines" ("ledger_account_id");--> statement-breakpoint
CREATE INDEX "journal_lines_department_id_index" ON "finance"."journal_lines" ("department_id");--> statement-breakpoint
CREATE INDEX "journal_lines_party_id_index" ON "finance"."journal_lines" ("party_id");--> statement-breakpoint
CREATE INDEX "ledger_accounts_company_id_created_at_index" ON "finance"."ledger_accounts" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "month_closes_company_id_status_created_at_index" ON "finance"."month_closes" ("company_id","status","created_at");--> statement-breakpoint
CREATE INDEX "month_closes_locked_by_id_index" ON "finance"."month_closes" ("locked_by_id");--> statement-breakpoint
CREATE INDEX "month_closes_submitted_by_id_index" ON "finance"."month_closes" ("submitted_by_id");--> statement-breakpoint
CREATE INDEX "reconciliations_company_id_status_created_at_index" ON "finance"."reconciliations" ("company_id","status","created_at");--> statement-breakpoint
CREATE INDEX "reconciliations_account_id_index" ON "finance"."reconciliations" ("account_id");--> statement-breakpoint
CREATE INDEX "reconciliations_reconciled_by_id_index" ON "finance"."reconciliations" ("reconciled_by_id");--> statement-breakpoint
CREATE INDEX "transactions_company_id_status_created_at_index" ON "finance"."transactions" ("company_id","status","created_at");--> statement-breakpoint
CREATE INDEX "transactions_account_id_index" ON "finance"."transactions" ("account_id");--> statement-breakpoint
CREATE INDEX "transactions_department_id_index" ON "finance"."transactions" ("department_id");--> statement-breakpoint
CREATE INDEX "transactions_source_id_index" ON "finance"."transactions" ("source_id");--> statement-breakpoint
CREATE INDEX "transactions_transfer_id_index" ON "finance"."transactions" ("transfer_id");--> statement-breakpoint
CREATE INDEX "transactions_journal_entry_id_index" ON "finance"."transactions" ("journal_entry_id");--> statement-breakpoint
CREATE INDEX "transactions_company_id_date_index" ON "finance"."transactions" ("company_id","date");--> statement-breakpoint
CREATE INDEX "approval_rule_versions_company_id_created_at_index" ON "operations"."approval_rule_versions" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "approval_rule_versions_published_by_id_index" ON "operations"."approval_rule_versions" ("published_by_id");--> statement-breakpoint
CREATE INDEX "approval_rules_company_id_created_at_index" ON "operations"."approval_rules" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "approval_steps_company_id_created_at_index" ON "operations"."approval_steps" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "approval_steps_approval_id_index" ON "operations"."approval_steps" ("approval_id");--> statement-breakpoint
CREATE INDEX "approval_steps_approver_id_index" ON "operations"."approval_steps" ("approver_id");--> statement-breakpoint
CREATE INDEX "approval_steps_delegate_of_id_index" ON "operations"."approval_steps" ("delegate_of_id");--> statement-breakpoint
CREATE INDEX "approvals_company_id_status_created_at_index" ON "operations"."approvals" ("company_id","status","created_at");--> statement-breakpoint
CREATE INDEX "approvals_subject_id_index" ON "operations"."approvals" ("subject_id");--> statement-breakpoint
CREATE INDEX "approvals_department_id_index" ON "operations"."approvals" ("department_id");--> statement-breakpoint
CREATE INDEX "approvals_requester_id_index" ON "operations"."approvals" ("requester_id");--> statement-breakpoint
CREATE INDEX "approvals_company_id_subject_type_subject_id_index" ON "operations"."approvals" ("company_id","subject_type","subject_id");--> statement-breakpoint
CREATE INDEX "approvals_company_id_created_at_index" ON "operations"."approvals" ("company_id","created_at") WHERE status = 'pending';--> statement-breakpoint
CREATE INDEX "receipts_company_id_status_created_at_index" ON "operations"."receipts" ("company_id","status","created_at");--> statement-breakpoint
CREATE INDEX "receipts_requisition_id_index" ON "operations"."receipts" ("requisition_id");--> statement-breakpoint
CREATE INDEX "receipts_document_id_index" ON "operations"."receipts" ("document_id");--> statement-breakpoint
CREATE UNIQUE INDEX "receipts_ebm_live_idx" ON "operations"."receipts" ("company_id","ebm_number") WHERE status <> 'rejected';--> statement-breakpoint
CREATE INDEX "requisition_items_company_id_created_at_index" ON "operations"."requisition_items" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "requisition_items_requisition_id_index" ON "operations"."requisition_items" ("requisition_id");--> statement-breakpoint
CREATE INDEX "requisitions_company_id_status_created_at_index" ON "operations"."requisitions" ("company_id","status","created_at");--> statement-breakpoint
CREATE INDEX "requisitions_department_id_index" ON "operations"."requisitions" ("department_id");--> statement-breakpoint
CREATE INDEX "requisitions_requester_id_index" ON "operations"."requisitions" ("requester_id");--> statement-breakpoint
CREATE INDEX "requisitions_link_id_index" ON "operations"."requisitions" ("link_id");--> statement-breakpoint
CREATE INDEX "commission_adjustments_company_id_status_created_at_index" ON "real_estate"."commission_adjustments" ("company_id","status","created_at");--> statement-breakpoint
CREATE INDEX "commission_adjustments_commission_id_index" ON "real_estate"."commission_adjustments" ("commission_id");--> statement-breakpoint
CREATE INDEX "commission_adjustments_requested_by_id_index" ON "real_estate"."commission_adjustments" ("requested_by_id");--> statement-breakpoint
CREATE UNIQUE INDEX "commission_adjustments_one_pending_idx" ON "real_estate"."commission_adjustments" ("commission_id") WHERE status = 'pending';--> statement-breakpoint
CREATE INDEX "commission_rates_company_id_created_at_index" ON "real_estate"."commission_rates" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "commission_rates_landlord_id_index" ON "real_estate"."commission_rates" ("landlord_id");--> statement-breakpoint
CREATE INDEX "commission_rates_property_id_index" ON "real_estate"."commission_rates" ("property_id");--> statement-breakpoint
CREATE INDEX "commissions_company_id_status_created_at_index" ON "real_estate"."commissions" ("company_id","status","created_at");--> statement-breakpoint
CREATE INDEX "commissions_landlord_id_index" ON "real_estate"."commissions" ("landlord_id");--> statement-breakpoint
CREATE INDEX "commissions_property_id_index" ON "real_estate"."commissions" ("property_id");--> statement-breakpoint
CREATE INDEX "commissions_source_id_index" ON "real_estate"."commissions" ("source_id");--> statement-breakpoint
CREATE INDEX "commissions_transaction_id_index" ON "real_estate"."commissions" ("transaction_id");--> statement-breakpoint
CREATE INDEX "deal_payments_company_id_created_at_index" ON "real_estate"."deal_payments" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "deal_payments_deal_id_index" ON "real_estate"."deal_payments" ("deal_id");--> statement-breakpoint
CREATE INDEX "deal_payments_transaction_id_index" ON "real_estate"."deal_payments" ("transaction_id");--> statement-breakpoint
CREATE INDEX "deals_company_id_created_at_index" ON "real_estate"."deals" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "deals_property_id_index" ON "real_estate"."deals" ("property_id");--> statement-breakpoint
CREATE INDEX "deals_owner_id_index" ON "real_estate"."deals" ("owner_id");--> statement-breakpoint
CREATE INDEX "landlords_company_id_created_at_index" ON "real_estate"."landlords" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "leases_company_id_status_created_at_index" ON "real_estate"."leases" ("company_id","status","created_at");--> statement-breakpoint
CREATE INDEX "leases_unit_id_index" ON "real_estate"."leases" ("unit_id");--> statement-breakpoint
CREATE INDEX "leases_tenant_id_index" ON "real_estate"."leases" ("tenant_id");--> statement-breakpoint
CREATE INDEX "leases_renewal_of_id_index" ON "real_estate"."leases" ("renewal_of_id");--> statement-breakpoint
CREATE INDEX "leases_contract_id_index" ON "real_estate"."leases" ("contract_id");--> statement-breakpoint
CREATE INDEX "maintenance_tickets_company_id_status_created_at_index" ON "real_estate"."maintenance_tickets" ("company_id","status","created_at");--> statement-breakpoint
CREATE INDEX "maintenance_tickets_property_id_index" ON "real_estate"."maintenance_tickets" ("property_id");--> statement-breakpoint
CREATE INDEX "maintenance_tickets_unit_id_index" ON "real_estate"."maintenance_tickets" ("unit_id");--> statement-breakpoint
CREATE INDEX "maintenance_tickets_assignee_id_index" ON "real_estate"."maintenance_tickets" ("assignee_id");--> statement-breakpoint
CREATE INDEX "maintenance_tickets_requisition_id_index" ON "real_estate"."maintenance_tickets" ("requisition_id");--> statement-breakpoint
CREATE INDEX "maintenance_tickets_bill_id_index" ON "real_estate"."maintenance_tickets" ("bill_id");--> statement-breakpoint
CREATE INDEX "payouts_company_id_status_created_at_index" ON "real_estate"."payouts" ("company_id","status","created_at");--> statement-breakpoint
CREATE INDEX "payouts_landlord_id_index" ON "real_estate"."payouts" ("landlord_id");--> statement-breakpoint
CREATE INDEX "payouts_transaction_id_index" ON "real_estate"."payouts" ("transaction_id");--> statement-breakpoint
CREATE UNIQUE INDEX "payouts_one_open_idx" ON "real_estate"."payouts" ("landlord_id","period") WHERE status in ('pending-approval', 'approved');--> statement-breakpoint
CREATE INDEX "properties_company_id_status_created_at_index" ON "real_estate"."properties" ("company_id","status","created_at");--> statement-breakpoint
CREATE INDEX "properties_landlord_id_index" ON "real_estate"."properties" ("landlord_id");--> statement-breakpoint
CREATE INDEX "properties_department_id_index" ON "real_estate"."properties" ("department_id");--> statement-breakpoint
CREATE UNIQUE INDEX "properties_company_upi_idx" ON "real_estate"."properties" ("company_id","upi") WHERE upi is not null;--> statement-breakpoint
CREATE INDEX "rent_invoices_company_id_created_at_index" ON "real_estate"."rent_invoices" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "rent_invoices_lease_id_index" ON "real_estate"."rent_invoices" ("lease_id");--> statement-breakpoint
CREATE INDEX "rent_payments_company_id_created_at_index" ON "real_estate"."rent_payments" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "rent_payments_lease_id_index" ON "real_estate"."rent_payments" ("lease_id");--> statement-breakpoint
CREATE INDEX "rent_payments_rent_invoice_id_index" ON "real_estate"."rent_payments" ("rent_invoice_id");--> statement-breakpoint
CREATE INDEX "rent_payments_transaction_id_index" ON "real_estate"."rent_payments" ("transaction_id");--> statement-breakpoint
CREATE INDEX "tenants_company_id_created_at_index" ON "real_estate"."tenants" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "tenants_company_id_phone_bidx_index" ON "real_estate"."tenants" ("company_id","phone_bidx");--> statement-breakpoint
CREATE INDEX "tenants_company_id_id_number_bidx_index" ON "real_estate"."tenants" ("company_id","id_number_bidx");--> statement-breakpoint
CREATE INDEX "units_company_id_created_at_index" ON "real_estate"."units" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "units_property_id_index" ON "real_estate"."units" ("property_id");--> statement-breakpoint
CREATE UNIQUE INDEX "units_property_label_idx" ON "real_estate"."units" ("property_id","label") WHERE deleted_at is null;--> statement-breakpoint
CREATE INDEX "check_ins_company_id_created_at_index" ON "events"."check_ins" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "check_ins_ticket_id_index" ON "events"."check_ins" ("ticket_id");--> statement-breakpoint
CREATE INDEX "check_ins_event_id_index" ON "events"."check_ins" ("event_id");--> statement-breakpoint
CREATE INDEX "check_ins_device_id_index" ON "events"."check_ins" ("device_id");--> statement-breakpoint
CREATE INDEX "check_ins_staff_id_index" ON "events"."check_ins" ("staff_id");--> statement-breakpoint
CREATE UNIQUE INDEX "check_ins_one_admission_idx" ON "events"."check_ins" ("ticket_id") WHERE not conflict;--> statement-breakpoint
CREATE INDEX "check_ins_event_id_at_index" ON "events"."check_ins" ("event_id","at");--> statement-breakpoint
CREATE INDEX "event_budget_lines_company_id_created_at_index" ON "events"."event_budget_lines" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "event_budget_lines_event_id_index" ON "events"."event_budget_lines" ("event_id");--> statement-breakpoint
CREATE INDEX "event_tasks_company_id_created_at_index" ON "events"."event_tasks" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "event_tasks_event_id_index" ON "events"."event_tasks" ("event_id");--> statement-breakpoint
CREATE INDEX "event_tasks_assignee_id_index" ON "events"."event_tasks" ("assignee_id");--> statement-breakpoint
CREATE INDEX "events_company_id_status_created_at_index" ON "events"."events" ("company_id","status","created_at");--> statement-breakpoint
CREATE INDEX "events_venue_id_index" ON "events"."events" ("venue_id");--> statement-breakpoint
CREATE INDEX "events_department_id_index" ON "events"."events" ("department_id");--> statement-breakpoint
CREATE INDEX "events_organizer_id_index" ON "events"."events" ("organizer_id");--> statement-breakpoint
CREATE INDEX "ticket_sales_company_id_status_created_at_index" ON "events"."ticket_sales" ("company_id","status","created_at");--> statement-breakpoint
CREATE INDEX "ticket_sales_event_id_index" ON "events"."ticket_sales" ("event_id");--> statement-breakpoint
CREATE INDEX "ticket_sales_ticket_type_id_index" ON "events"."ticket_sales" ("ticket_type_id");--> statement-breakpoint
CREATE INDEX "ticket_sales_account_id_index" ON "events"."ticket_sales" ("account_id");--> statement-breakpoint
CREATE INDEX "ticket_sales_seller_id_index" ON "events"."ticket_sales" ("seller_id");--> statement-breakpoint
CREATE INDEX "ticket_sales_transaction_id_index" ON "events"."ticket_sales" ("transaction_id");--> statement-breakpoint
CREATE INDEX "ticket_types_company_id_created_at_index" ON "events"."ticket_types" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "ticket_types_event_id_index" ON "events"."ticket_types" ("event_id");--> statement-breakpoint
CREATE INDEX "tickets_company_id_status_created_at_index" ON "events"."tickets" ("company_id","status","created_at");--> statement-breakpoint
CREATE INDEX "tickets_sale_id_index" ON "events"."tickets" ("sale_id");--> statement-breakpoint
CREATE INDEX "tickets_ticket_type_id_index" ON "events"."tickets" ("ticket_type_id");--> statement-breakpoint
CREATE INDEX "tickets_event_id_index" ON "events"."tickets" ("event_id");--> statement-breakpoint
CREATE INDEX "venues_company_id_created_at_index" ON "events"."venues" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "customers_company_id_created_at_index" ON "ecommerce"."customers" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "customers_company_id_phone_bidx_index" ON "ecommerce"."customers" ("company_id","phone_bidx");--> statement-breakpoint
CREATE INDEX "order_lines_company_id_created_at_index" ON "ecommerce"."order_lines" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "order_lines_order_id_index" ON "ecommerce"."order_lines" ("order_id");--> statement-breakpoint
CREATE INDEX "order_lines_variant_id_index" ON "ecommerce"."order_lines" ("variant_id");--> statement-breakpoint
CREATE INDEX "orders_company_id_status_created_at_index" ON "ecommerce"."orders" ("company_id","status","created_at");--> statement-breakpoint
CREATE INDEX "orders_customer_id_index" ON "ecommerce"."orders" ("customer_id");--> statement-breakpoint
CREATE INDEX "orders_transaction_id_index" ON "ecommerce"."orders" ("transaction_id");--> statement-breakpoint
CREATE INDEX "orders_invoice_id_index" ON "ecommerce"."orders" ("invoice_id");--> statement-breakpoint
CREATE INDEX "products_company_id_status_created_at_index" ON "ecommerce"."products" ("company_id","status","created_at");--> statement-breakpoint
CREATE INDEX "products_supplier_id_index" ON "ecommerce"."products" ("supplier_id");--> statement-breakpoint
CREATE INDEX "purchase_order_lines_company_id_created_at_index" ON "ecommerce"."purchase_order_lines" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "purchase_order_lines_purchase_order_id_index" ON "ecommerce"."purchase_order_lines" ("purchase_order_id");--> statement-breakpoint
CREATE INDEX "purchase_order_lines_variant_id_index" ON "ecommerce"."purchase_order_lines" ("variant_id");--> statement-breakpoint
CREATE INDEX "purchase_orders_company_id_status_created_at_index" ON "ecommerce"."purchase_orders" ("company_id","status","created_at");--> statement-breakpoint
CREATE INDEX "purchase_orders_supplier_id_index" ON "ecommerce"."purchase_orders" ("supplier_id");--> statement-breakpoint
CREATE INDEX "purchase_orders_bill_id_index" ON "ecommerce"."purchase_orders" ("bill_id");--> statement-breakpoint
CREATE INDEX "purchase_orders_approved_by_id_index" ON "ecommerce"."purchase_orders" ("approved_by_id");--> statement-breakpoint
CREATE INDEX "return_lines_company_id_created_at_index" ON "ecommerce"."return_lines" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "return_lines_return_id_index" ON "ecommerce"."return_lines" ("return_id");--> statement-breakpoint
CREATE INDEX "return_lines_order_line_id_index" ON "ecommerce"."return_lines" ("order_line_id");--> statement-breakpoint
CREATE INDEX "returns_company_id_status_created_at_index" ON "ecommerce"."returns" ("company_id","status","created_at");--> statement-breakpoint
CREATE INDEX "returns_order_id_index" ON "ecommerce"."returns" ("order_id");--> statement-breakpoint
CREATE INDEX "stock_adjustments_company_id_status_created_at_index" ON "ecommerce"."stock_adjustments" ("company_id","status","created_at");--> statement-breakpoint
CREATE INDEX "stock_adjustments_variant_id_index" ON "ecommerce"."stock_adjustments" ("variant_id");--> statement-breakpoint
CREATE INDEX "stock_movements_company_id_created_at_index" ON "ecommerce"."stock_movements" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "stock_movements_variant_id_index" ON "ecommerce"."stock_movements" ("variant_id");--> statement-breakpoint
CREATE INDEX "stock_movements_source_id_index" ON "ecommerce"."stock_movements" ("source_id");--> statement-breakpoint
CREATE INDEX "stock_movements_by_id_index" ON "ecommerce"."stock_movements" ("by_id");--> statement-breakpoint
CREATE INDEX "stock_movements_company_id_variant_id_at_index" ON "ecommerce"."stock_movements" ("company_id","variant_id","at");--> statement-breakpoint
CREATE INDEX "suppliers_company_id_created_at_index" ON "ecommerce"."suppliers" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "variants_company_id_created_at_index" ON "ecommerce"."variants" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "variants_product_id_index" ON "ecommerce"."variants" ("product_id");--> statement-breakpoint
CREATE INDEX "contract_versions_company_id_created_at_index" ON "compliance"."contract_versions" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "contract_versions_contract_id_index" ON "compliance"."contract_versions" ("contract_id");--> statement-breakpoint
CREATE INDEX "contract_versions_document_id_index" ON "compliance"."contract_versions" ("document_id");--> statement-breakpoint
CREATE INDEX "contracts_company_id_status_created_at_index" ON "compliance"."contracts" ("company_id","status","created_at");--> statement-breakpoint
CREATE INDEX "contracts_department_id_index" ON "compliance"."contracts" ("department_id");--> statement-breakpoint
CREATE INDEX "contracts_owner_id_index" ON "compliance"."contracts" ("owner_id");--> statement-breakpoint
CREATE INDEX "contracts_renewal_of_id_index" ON "compliance"."contracts" ("renewal_of_id");--> statement-breakpoint
CREATE INDEX "contracts_renewed_by_id_index" ON "compliance"."contracts" ("renewed_by_id");--> statement-breakpoint
CREATE INDEX "payroll_lines_company_id_created_at_index" ON "compliance"."payroll_lines" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "payroll_lines_user_id_index" ON "compliance"."payroll_lines" ("user_id");--> statement-breakpoint
CREATE INDEX "payroll_lines_department_id_index" ON "compliance"."payroll_lines" ("department_id");--> statement-breakpoint
CREATE INDEX "tax_obligations_company_id_created_at_index" ON "compliance"."tax_obligations" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "tax_returns_company_id_status_created_at_index" ON "compliance"."tax_returns" ("company_id","status","created_at");--> statement-breakpoint
CREATE INDEX "tax_returns_transaction_id_index" ON "compliance"."tax_returns" ("transaction_id");--> statement-breakpoint
CREATE INDEX "wht_certificates_company_id_created_at_index" ON "compliance"."wht_certificates" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "wht_certificates_bill_id_index" ON "compliance"."wht_certificates" ("bill_id");--> statement-breakpoint
CREATE INDEX "audit_events_company_id_created_at_index" ON "records"."audit_events" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "audit_events_actor_id_index" ON "records"."audit_events" ("actor_id");--> statement-breakpoint
CREATE INDEX "audit_events_entity_id_index" ON "records"."audit_events" ("entity_id");--> statement-breakpoint
CREATE INDEX "audit_events_session_id_index" ON "records"."audit_events" ("session_id");--> statement-breakpoint
CREATE INDEX "audit_events_on_behalf_of_id_index" ON "records"."audit_events" ("on_behalf_of_id");--> statement-breakpoint
CREATE INDEX "audit_events_company_id_entity_type_entity_id_index" ON "records"."audit_events" ("company_id","entity_type","entity_id");--> statement-breakpoint
CREATE INDEX "audit_events_company_id_at_index" ON "records"."audit_events" ("company_id","at");--> statement-breakpoint
CREATE INDEX "comments_company_id_created_at_index" ON "records"."comments" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "comments_entity_id_index" ON "records"."comments" ("entity_id");--> statement-breakpoint
CREATE INDEX "comments_author_id_index" ON "records"."comments" ("author_id");--> statement-breakpoint
CREATE INDEX "comments_company_id_entity_type_entity_id_index" ON "records"."comments" ("company_id","entity_type","entity_id");--> statement-breakpoint
CREATE INDEX "document_links_company_id_created_at_index" ON "records"."document_links" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "document_links_document_id_index" ON "records"."document_links" ("document_id");--> statement-breakpoint
CREATE INDEX "document_links_entity_id_index" ON "records"."document_links" ("entity_id");--> statement-breakpoint
CREATE INDEX "document_links_company_id_entity_type_entity_id_index" ON "records"."document_links" ("company_id","entity_type","entity_id");--> statement-breakpoint
CREATE INDEX "documents_company_id_created_at_index" ON "records"."documents" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "documents_uploader_id_index" ON "records"."documents" ("uploader_id");--> statement-breakpoint
CREATE INDEX "notification_prefs_company_id_created_at_index" ON "records"."notification_prefs" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "notification_prefs_user_id_index" ON "records"."notification_prefs" ("user_id");--> statement-breakpoint
CREATE INDEX "notifications_company_id_created_at_index" ON "records"."notifications" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "notifications_user_id_index" ON "records"."notifications" ("user_id");--> statement-breakpoint
CREATE INDEX "notifications_user_id_done_at_created_at_index" ON "records"."notifications" ("user_id","done_at","created_at");--> statement-breakpoint
CREATE INDEX "idempotency_records_expires_at_index" ON "infra"."idempotency_records" ("expires_at");--> statement-breakpoint
CREATE INDEX "import_jobs_company_id_status_created_at_index" ON "infra"."import_jobs" ("company_id","status","created_at");--> statement-breakpoint
CREATE INDEX "import_jobs_by_id_index" ON "infra"."import_jobs" ("by_id");--> statement-breakpoint
CREATE INDEX "import_rows_company_id_created_at_index" ON "infra"."import_rows" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "import_rows_import_job_id_index" ON "infra"."import_rows" ("import_job_id");--> statement-breakpoint
CREATE INDEX "import_rows_created_entity_id_index" ON "infra"."import_rows" ("created_entity_id");--> statement-breakpoint
CREATE INDEX "search_index_company_id_created_at_index" ON "infra"."search_index" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "search_index_entity_id_index" ON "infra"."search_index" ("entity_id");--> statement-breakpoint
CREATE INDEX "search_index_department_id_index" ON "infra"."search_index" ("department_id");--> statement-breakpoint
ALTER TABLE "platform"."impersonations" ADD CONSTRAINT "impersonations_platform_user_id_platform_users_id_fkey" FOREIGN KEY ("platform_user_id") REFERENCES "platform"."platform_users"("id");--> statement-breakpoint
ALTER TABLE "platform"."impersonations" ADD CONSTRAINT "impersonations_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "platform"."sessions" ADD CONSTRAINT "sessions_platform_user_id_platform_users_id_fkey" FOREIGN KEY ("platform_user_id") REFERENCES "platform"."platform_users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "identity"."access_requests" ADD CONSTRAINT "access_requests_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "identity"."access_requests" ADD CONSTRAINT "access_requests_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "identity"."users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "identity"."backup_codes" ADD CONSTRAINT "backup_codes_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "identity"."backup_codes" ADD CONSTRAINT "backup_codes_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "identity"."users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "identity"."delegations" ADD CONSTRAINT "delegations_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "identity"."delegations" ADD CONSTRAINT "delegations_from_id_users_id_fkey" FOREIGN KEY ("from_id") REFERENCES "identity"."users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "identity"."delegations" ADD CONSTRAINT "delegations_to_id_users_id_fkey" FOREIGN KEY ("to_id") REFERENCES "identity"."users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "identity"."drafts" ADD CONSTRAINT "drafts_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "identity"."drafts" ADD CONSTRAINT "drafts_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "identity"."users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "identity"."login_events" ADD CONSTRAINT "login_events_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "identity"."login_events" ADD CONSTRAINT "login_events_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "identity"."users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "identity"."report_states" ADD CONSTRAINT "report_states_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "identity"."report_states" ADD CONSTRAINT "report_states_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "identity"."users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "identity"."role_versions" ADD CONSTRAINT "role_versions_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "identity"."role_versions" ADD CONSTRAINT "role_versions_role_id_roles_id_fkey" FOREIGN KEY ("role_id") REFERENCES "identity"."roles"("id");--> statement-breakpoint
ALTER TABLE "identity"."roles" ADD CONSTRAINT "roles_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "identity"."sessions" ADD CONSTRAINT "sessions_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "identity"."sessions" ADD CONSTRAINT "sessions_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "identity"."users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "identity"."totp_secrets" ADD CONSTRAINT "totp_secrets_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "identity"."totp_secrets" ADD CONSTRAINT "totp_secrets_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "identity"."users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "identity"."trusted_devices" ADD CONSTRAINT "trusted_devices_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "identity"."trusted_devices" ADD CONSTRAINT "trusted_devices_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "identity"."users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "identity"."user_preferences" ADD CONSTRAINT "user_preferences_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "identity"."user_preferences" ADD CONSTRAINT "user_preferences_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "identity"."users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "identity"."users" ADD CONSTRAINT "users_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "org"."company_profile" ADD CONSTRAINT "company_profile_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "org"."departments" ADD CONSTRAINT "departments_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "org"."departments" ADD CONSTRAINT "departments_head_id_users_id_fkey" FOREIGN KEY ("head_id") REFERENCES "identity"."users"("id");--> statement-breakpoint
ALTER TABLE "org"."number_counters" ADD CONSTRAINT "number_counters_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "org"."number_formats" ADD CONSTRAINT "number_formats_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "org"."setup_state" ADD CONSTRAINT "setup_state_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "org"."tax_rate_versions" ADD CONSTRAINT "tax_rate_versions_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "finance"."account_balances" ADD CONSTRAINT "account_balances_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "finance"."account_balances" ADD CONSTRAINT "account_balances_account_id_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "finance"."accounts"("id");--> statement-breakpoint
ALTER TABLE "finance"."accounts" ADD CONSTRAINT "accounts_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "finance"."accounts" ADD CONSTRAINT "accounts_custodian_id_users_id_fkey" FOREIGN KEY ("custodian_id") REFERENCES "identity"."users"("id");--> statement-breakpoint
ALTER TABLE "finance"."accounts" ADD CONSTRAINT "accounts_ledger_account_id_ledger_accounts_id_fkey" FOREIGN KEY ("ledger_account_id") REFERENCES "finance"."ledger_accounts"("id");--> statement-breakpoint
ALTER TABLE "finance"."bank_statement_lines" ADD CONSTRAINT "bank_statement_lines_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "finance"."bank_statement_lines" ADD CONSTRAINT "bank_statement_lines_account_id_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "finance"."accounts"("id");--> statement-breakpoint
ALTER TABLE "finance"."bank_statement_lines" ADD CONSTRAINT "bank_statement_lines_AVoUMx3m7vy6_fkey" FOREIGN KEY ("matched_transaction_id") REFERENCES "finance"."transactions"("id");--> statement-breakpoint
ALTER TABLE "finance"."bill_lines" ADD CONSTRAINT "bill_lines_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "finance"."bill_lines" ADD CONSTRAINT "bill_lines_bill_id_bills_id_fkey" FOREIGN KEY ("bill_id") REFERENCES "finance"."bills"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "finance"."bills" ADD CONSTRAINT "bills_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "finance"."bills" ADD CONSTRAINT "bills_pay_from_account_id_accounts_id_fkey" FOREIGN KEY ("pay_from_account_id") REFERENCES "finance"."accounts"("id");--> statement-breakpoint
ALTER TABLE "finance"."bills" ADD CONSTRAINT "bills_transaction_id_transactions_id_fkey" FOREIGN KEY ("transaction_id") REFERENCES "finance"."transactions"("id");--> statement-breakpoint
ALTER TABLE "finance"."budget_lines" ADD CONSTRAINT "budget_lines_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "finance"."budget_lines" ADD CONSTRAINT "budget_lines_budget_id_budgets_id_fkey" FOREIGN KEY ("budget_id") REFERENCES "finance"."budgets"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "finance"."budgets" ADD CONSTRAINT "budgets_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "finance"."close_tasks" ADD CONSTRAINT "close_tasks_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "finance"."close_tasks" ADD CONSTRAINT "close_tasks_month_close_id_month_closes_id_fkey" FOREIGN KEY ("month_close_id") REFERENCES "finance"."month_closes"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "finance"."close_tasks" ADD CONSTRAINT "close_tasks_done_by_id_users_id_fkey" FOREIGN KEY ("done_by_id") REFERENCES "identity"."users"("id");--> statement-breakpoint
ALTER TABLE "finance"."invoice_lines" ADD CONSTRAINT "invoice_lines_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "finance"."invoice_lines" ADD CONSTRAINT "invoice_lines_invoice_id_invoices_id_fkey" FOREIGN KEY ("invoice_id") REFERENCES "finance"."invoices"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "finance"."invoices" ADD CONSTRAINT "invoices_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "finance"."invoices" ADD CONSTRAINT "invoices_transaction_id_transactions_id_fkey" FOREIGN KEY ("transaction_id") REFERENCES "finance"."transactions"("id");--> statement-breakpoint
ALTER TABLE "finance"."journal_entries" ADD CONSTRAINT "journal_entries_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "finance"."journal_lines" ADD CONSTRAINT "journal_lines_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "finance"."journal_lines" ADD CONSTRAINT "journal_lines_entry_id_journal_entries_id_fkey" FOREIGN KEY ("entry_id") REFERENCES "finance"."journal_entries"("id");--> statement-breakpoint
ALTER TABLE "finance"."journal_lines" ADD CONSTRAINT "journal_lines_ledger_account_id_ledger_accounts_id_fkey" FOREIGN KEY ("ledger_account_id") REFERENCES "finance"."ledger_accounts"("id");--> statement-breakpoint
ALTER TABLE "finance"."ledger_accounts" ADD CONSTRAINT "ledger_accounts_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "finance"."month_closes" ADD CONSTRAINT "month_closes_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "finance"."month_closes" ADD CONSTRAINT "month_closes_locked_by_id_users_id_fkey" FOREIGN KEY ("locked_by_id") REFERENCES "identity"."users"("id");--> statement-breakpoint
ALTER TABLE "finance"."month_closes" ADD CONSTRAINT "month_closes_submitted_by_id_users_id_fkey" FOREIGN KEY ("submitted_by_id") REFERENCES "identity"."users"("id");--> statement-breakpoint
ALTER TABLE "finance"."reconciliations" ADD CONSTRAINT "reconciliations_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "finance"."reconciliations" ADD CONSTRAINT "reconciliations_account_id_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "finance"."accounts"("id");--> statement-breakpoint
ALTER TABLE "finance"."reconciliations" ADD CONSTRAINT "reconciliations_reconciled_by_id_users_id_fkey" FOREIGN KEY ("reconciled_by_id") REFERENCES "identity"."users"("id");--> statement-breakpoint
ALTER TABLE "finance"."transactions" ADD CONSTRAINT "transactions_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "finance"."transactions" ADD CONSTRAINT "transactions_account_id_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "finance"."accounts"("id");--> statement-breakpoint
ALTER TABLE "finance"."transactions" ADD CONSTRAINT "transactions_journal_entry_id_journal_entries_id_fkey" FOREIGN KEY ("journal_entry_id") REFERENCES "finance"."journal_entries"("id");--> statement-breakpoint
ALTER TABLE "operations"."approval_rule_versions" ADD CONSTRAINT "approval_rule_versions_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "operations"."approval_rule_versions" ADD CONSTRAINT "approval_rule_versions_published_by_id_users_id_fkey" FOREIGN KEY ("published_by_id") REFERENCES "identity"."users"("id");--> statement-breakpoint
ALTER TABLE "operations"."approval_rules" ADD CONSTRAINT "approval_rules_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "operations"."approval_steps" ADD CONSTRAINT "approval_steps_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "operations"."approval_steps" ADD CONSTRAINT "approval_steps_approval_id_approvals_id_fkey" FOREIGN KEY ("approval_id") REFERENCES "operations"."approvals"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "operations"."approval_steps" ADD CONSTRAINT "approval_steps_approver_id_users_id_fkey" FOREIGN KEY ("approver_id") REFERENCES "identity"."users"("id");--> statement-breakpoint
ALTER TABLE "operations"."approval_steps" ADD CONSTRAINT "approval_steps_delegate_of_id_users_id_fkey" FOREIGN KEY ("delegate_of_id") REFERENCES "identity"."users"("id");--> statement-breakpoint
ALTER TABLE "operations"."approvals" ADD CONSTRAINT "approvals_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "operations"."approvals" ADD CONSTRAINT "approvals_requester_id_users_id_fkey" FOREIGN KEY ("requester_id") REFERENCES "identity"."users"("id");--> statement-breakpoint
ALTER TABLE "operations"."receipts" ADD CONSTRAINT "receipts_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "operations"."receipts" ADD CONSTRAINT "receipts_requisition_id_requisitions_id_fkey" FOREIGN KEY ("requisition_id") REFERENCES "operations"."requisitions"("id");--> statement-breakpoint
ALTER TABLE "operations"."requisition_items" ADD CONSTRAINT "requisition_items_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "operations"."requisition_items" ADD CONSTRAINT "requisition_items_requisition_id_requisitions_id_fkey" FOREIGN KEY ("requisition_id") REFERENCES "operations"."requisitions"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "operations"."requisitions" ADD CONSTRAINT "requisitions_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "operations"."requisitions" ADD CONSTRAINT "requisitions_requester_id_users_id_fkey" FOREIGN KEY ("requester_id") REFERENCES "identity"."users"("id");--> statement-breakpoint
ALTER TABLE "real_estate"."commission_adjustments" ADD CONSTRAINT "commission_adjustments_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "real_estate"."commission_adjustments" ADD CONSTRAINT "commission_adjustments_commission_id_commissions_id_fkey" FOREIGN KEY ("commission_id") REFERENCES "real_estate"."commissions"("id");--> statement-breakpoint
ALTER TABLE "real_estate"."commission_adjustments" ADD CONSTRAINT "commission_adjustments_requested_by_id_users_id_fkey" FOREIGN KEY ("requested_by_id") REFERENCES "identity"."users"("id");--> statement-breakpoint
ALTER TABLE "real_estate"."commission_rates" ADD CONSTRAINT "commission_rates_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "real_estate"."commission_rates" ADD CONSTRAINT "commission_rates_landlord_id_landlords_id_fkey" FOREIGN KEY ("landlord_id") REFERENCES "real_estate"."landlords"("id");--> statement-breakpoint
ALTER TABLE "real_estate"."commission_rates" ADD CONSTRAINT "commission_rates_property_id_properties_id_fkey" FOREIGN KEY ("property_id") REFERENCES "real_estate"."properties"("id");--> statement-breakpoint
ALTER TABLE "real_estate"."commissions" ADD CONSTRAINT "commissions_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "real_estate"."commissions" ADD CONSTRAINT "commissions_landlord_id_landlords_id_fkey" FOREIGN KEY ("landlord_id") REFERENCES "real_estate"."landlords"("id");--> statement-breakpoint
ALTER TABLE "real_estate"."commissions" ADD CONSTRAINT "commissions_property_id_properties_id_fkey" FOREIGN KEY ("property_id") REFERENCES "real_estate"."properties"("id");--> statement-breakpoint
ALTER TABLE "real_estate"."commissions" ADD CONSTRAINT "commissions_transaction_id_transactions_id_fkey" FOREIGN KEY ("transaction_id") REFERENCES "finance"."transactions"("id");--> statement-breakpoint
ALTER TABLE "real_estate"."deal_payments" ADD CONSTRAINT "deal_payments_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "real_estate"."deal_payments" ADD CONSTRAINT "deal_payments_deal_id_deals_id_fkey" FOREIGN KEY ("deal_id") REFERENCES "real_estate"."deals"("id");--> statement-breakpoint
ALTER TABLE "real_estate"."deal_payments" ADD CONSTRAINT "deal_payments_transaction_id_transactions_id_fkey" FOREIGN KEY ("transaction_id") REFERENCES "finance"."transactions"("id");--> statement-breakpoint
ALTER TABLE "real_estate"."deals" ADD CONSTRAINT "deals_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "real_estate"."deals" ADD CONSTRAINT "deals_property_id_properties_id_fkey" FOREIGN KEY ("property_id") REFERENCES "real_estate"."properties"("id");--> statement-breakpoint
ALTER TABLE "real_estate"."deals" ADD CONSTRAINT "deals_owner_id_users_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "identity"."users"("id");--> statement-breakpoint
ALTER TABLE "real_estate"."landlords" ADD CONSTRAINT "landlords_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "real_estate"."leases" ADD CONSTRAINT "leases_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "real_estate"."leases" ADD CONSTRAINT "leases_unit_id_units_id_fkey" FOREIGN KEY ("unit_id") REFERENCES "real_estate"."units"("id");--> statement-breakpoint
ALTER TABLE "real_estate"."leases" ADD CONSTRAINT "leases_tenant_id_tenants_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "real_estate"."tenants"("id");--> statement-breakpoint
ALTER TABLE "real_estate"."maintenance_tickets" ADD CONSTRAINT "maintenance_tickets_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "real_estate"."maintenance_tickets" ADD CONSTRAINT "maintenance_tickets_property_id_properties_id_fkey" FOREIGN KEY ("property_id") REFERENCES "real_estate"."properties"("id");--> statement-breakpoint
ALTER TABLE "real_estate"."maintenance_tickets" ADD CONSTRAINT "maintenance_tickets_unit_id_units_id_fkey" FOREIGN KEY ("unit_id") REFERENCES "real_estate"."units"("id");--> statement-breakpoint
ALTER TABLE "real_estate"."maintenance_tickets" ADD CONSTRAINT "maintenance_tickets_assignee_id_users_id_fkey" FOREIGN KEY ("assignee_id") REFERENCES "identity"."users"("id");--> statement-breakpoint
ALTER TABLE "real_estate"."maintenance_tickets" ADD CONSTRAINT "maintenance_tickets_requisition_id_requisitions_id_fkey" FOREIGN KEY ("requisition_id") REFERENCES "operations"."requisitions"("id");--> statement-breakpoint
ALTER TABLE "real_estate"."maintenance_tickets" ADD CONSTRAINT "maintenance_tickets_bill_id_bills_id_fkey" FOREIGN KEY ("bill_id") REFERENCES "finance"."bills"("id");--> statement-breakpoint
ALTER TABLE "real_estate"."payouts" ADD CONSTRAINT "payouts_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "real_estate"."payouts" ADD CONSTRAINT "payouts_landlord_id_landlords_id_fkey" FOREIGN KEY ("landlord_id") REFERENCES "real_estate"."landlords"("id");--> statement-breakpoint
ALTER TABLE "real_estate"."payouts" ADD CONSTRAINT "payouts_transaction_id_transactions_id_fkey" FOREIGN KEY ("transaction_id") REFERENCES "finance"."transactions"("id");--> statement-breakpoint
ALTER TABLE "real_estate"."properties" ADD CONSTRAINT "properties_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "real_estate"."properties" ADD CONSTRAINT "properties_landlord_id_landlords_id_fkey" FOREIGN KEY ("landlord_id") REFERENCES "real_estate"."landlords"("id");--> statement-breakpoint
ALTER TABLE "real_estate"."rent_invoices" ADD CONSTRAINT "rent_invoices_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "real_estate"."rent_invoices" ADD CONSTRAINT "rent_invoices_lease_id_leases_id_fkey" FOREIGN KEY ("lease_id") REFERENCES "real_estate"."leases"("id");--> statement-breakpoint
ALTER TABLE "real_estate"."rent_payments" ADD CONSTRAINT "rent_payments_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "real_estate"."rent_payments" ADD CONSTRAINT "rent_payments_lease_id_leases_id_fkey" FOREIGN KEY ("lease_id") REFERENCES "real_estate"."leases"("id");--> statement-breakpoint
ALTER TABLE "real_estate"."rent_payments" ADD CONSTRAINT "rent_payments_rent_invoice_id_rent_invoices_id_fkey" FOREIGN KEY ("rent_invoice_id") REFERENCES "real_estate"."rent_invoices"("id");--> statement-breakpoint
ALTER TABLE "real_estate"."rent_payments" ADD CONSTRAINT "rent_payments_transaction_id_transactions_id_fkey" FOREIGN KEY ("transaction_id") REFERENCES "finance"."transactions"("id");--> statement-breakpoint
ALTER TABLE "real_estate"."tenants" ADD CONSTRAINT "tenants_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "real_estate"."units" ADD CONSTRAINT "units_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "real_estate"."units" ADD CONSTRAINT "units_property_id_properties_id_fkey" FOREIGN KEY ("property_id") REFERENCES "real_estate"."properties"("id");--> statement-breakpoint
ALTER TABLE "events"."check_ins" ADD CONSTRAINT "check_ins_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "events"."check_ins" ADD CONSTRAINT "check_ins_ticket_id_tickets_id_fkey" FOREIGN KEY ("ticket_id") REFERENCES "events"."tickets"("id");--> statement-breakpoint
ALTER TABLE "events"."check_ins" ADD CONSTRAINT "check_ins_event_id_events_id_fkey" FOREIGN KEY ("event_id") REFERENCES "events"."events"("id");--> statement-breakpoint
ALTER TABLE "events"."check_ins" ADD CONSTRAINT "check_ins_staff_id_users_id_fkey" FOREIGN KEY ("staff_id") REFERENCES "identity"."users"("id");--> statement-breakpoint
ALTER TABLE "events"."event_budget_lines" ADD CONSTRAINT "event_budget_lines_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "events"."event_budget_lines" ADD CONSTRAINT "event_budget_lines_event_id_events_id_fkey" FOREIGN KEY ("event_id") REFERENCES "events"."events"("id");--> statement-breakpoint
ALTER TABLE "events"."event_tasks" ADD CONSTRAINT "event_tasks_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "events"."event_tasks" ADD CONSTRAINT "event_tasks_event_id_events_id_fkey" FOREIGN KEY ("event_id") REFERENCES "events"."events"("id");--> statement-breakpoint
ALTER TABLE "events"."event_tasks" ADD CONSTRAINT "event_tasks_assignee_id_users_id_fkey" FOREIGN KEY ("assignee_id") REFERENCES "identity"."users"("id");--> statement-breakpoint
ALTER TABLE "events"."events" ADD CONSTRAINT "events_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "events"."events" ADD CONSTRAINT "events_venue_id_venues_id_fkey" FOREIGN KEY ("venue_id") REFERENCES "events"."venues"("id");--> statement-breakpoint
ALTER TABLE "events"."events" ADD CONSTRAINT "events_organizer_id_users_id_fkey" FOREIGN KEY ("organizer_id") REFERENCES "identity"."users"("id");--> statement-breakpoint
ALTER TABLE "events"."events" ADD CONSTRAINT "events_closed_by_users_id_fkey" FOREIGN KEY ("closed_by") REFERENCES "identity"."users"("id");--> statement-breakpoint
ALTER TABLE "events"."ticket_sales" ADD CONSTRAINT "ticket_sales_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "events"."ticket_sales" ADD CONSTRAINT "ticket_sales_event_id_events_id_fkey" FOREIGN KEY ("event_id") REFERENCES "events"."events"("id");--> statement-breakpoint
ALTER TABLE "events"."ticket_sales" ADD CONSTRAINT "ticket_sales_ticket_type_id_ticket_types_id_fkey" FOREIGN KEY ("ticket_type_id") REFERENCES "events"."ticket_types"("id");--> statement-breakpoint
ALTER TABLE "events"."ticket_sales" ADD CONSTRAINT "ticket_sales_account_id_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "finance"."accounts"("id");--> statement-breakpoint
ALTER TABLE "events"."ticket_sales" ADD CONSTRAINT "ticket_sales_seller_id_users_id_fkey" FOREIGN KEY ("seller_id") REFERENCES "identity"."users"("id");--> statement-breakpoint
ALTER TABLE "events"."ticket_sales" ADD CONSTRAINT "ticket_sales_transaction_id_transactions_id_fkey" FOREIGN KEY ("transaction_id") REFERENCES "finance"."transactions"("id");--> statement-breakpoint
ALTER TABLE "events"."ticket_types" ADD CONSTRAINT "ticket_types_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "events"."ticket_types" ADD CONSTRAINT "ticket_types_event_id_events_id_fkey" FOREIGN KEY ("event_id") REFERENCES "events"."events"("id");--> statement-breakpoint
ALTER TABLE "events"."tickets" ADD CONSTRAINT "tickets_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "events"."tickets" ADD CONSTRAINT "tickets_sale_id_ticket_sales_id_fkey" FOREIGN KEY ("sale_id") REFERENCES "events"."ticket_sales"("id");--> statement-breakpoint
ALTER TABLE "events"."tickets" ADD CONSTRAINT "tickets_ticket_type_id_ticket_types_id_fkey" FOREIGN KEY ("ticket_type_id") REFERENCES "events"."ticket_types"("id");--> statement-breakpoint
ALTER TABLE "events"."tickets" ADD CONSTRAINT "tickets_event_id_events_id_fkey" FOREIGN KEY ("event_id") REFERENCES "events"."events"("id");--> statement-breakpoint
ALTER TABLE "events"."venues" ADD CONSTRAINT "venues_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "ecommerce"."customers" ADD CONSTRAINT "customers_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "ecommerce"."order_lines" ADD CONSTRAINT "order_lines_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "ecommerce"."order_lines" ADD CONSTRAINT "order_lines_order_id_orders_id_fkey" FOREIGN KEY ("order_id") REFERENCES "ecommerce"."orders"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "ecommerce"."order_lines" ADD CONSTRAINT "order_lines_variant_id_variants_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "ecommerce"."variants"("id");--> statement-breakpoint
ALTER TABLE "ecommerce"."orders" ADD CONSTRAINT "orders_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "ecommerce"."orders" ADD CONSTRAINT "orders_customer_id_customers_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "ecommerce"."customers"("id");--> statement-breakpoint
ALTER TABLE "ecommerce"."orders" ADD CONSTRAINT "orders_transaction_id_transactions_id_fkey" FOREIGN KEY ("transaction_id") REFERENCES "finance"."transactions"("id");--> statement-breakpoint
ALTER TABLE "ecommerce"."orders" ADD CONSTRAINT "orders_invoice_id_invoices_id_fkey" FOREIGN KEY ("invoice_id") REFERENCES "finance"."invoices"("id");--> statement-breakpoint
ALTER TABLE "ecommerce"."products" ADD CONSTRAINT "products_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "ecommerce"."products" ADD CONSTRAINT "products_supplier_id_suppliers_id_fkey" FOREIGN KEY ("supplier_id") REFERENCES "ecommerce"."suppliers"("id");--> statement-breakpoint
ALTER TABLE "ecommerce"."purchase_order_lines" ADD CONSTRAINT "purchase_order_lines_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "ecommerce"."purchase_order_lines" ADD CONSTRAINT "purchase_order_lines_purchase_order_id_purchase_orders_id_fkey" FOREIGN KEY ("purchase_order_id") REFERENCES "ecommerce"."purchase_orders"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "ecommerce"."purchase_order_lines" ADD CONSTRAINT "purchase_order_lines_variant_id_variants_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "ecommerce"."variants"("id");--> statement-breakpoint
ALTER TABLE "ecommerce"."purchase_orders" ADD CONSTRAINT "purchase_orders_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "ecommerce"."purchase_orders" ADD CONSTRAINT "purchase_orders_supplier_id_suppliers_id_fkey" FOREIGN KEY ("supplier_id") REFERENCES "ecommerce"."suppliers"("id");--> statement-breakpoint
ALTER TABLE "ecommerce"."purchase_orders" ADD CONSTRAINT "purchase_orders_bill_id_bills_id_fkey" FOREIGN KEY ("bill_id") REFERENCES "finance"."bills"("id");--> statement-breakpoint
ALTER TABLE "ecommerce"."purchase_orders" ADD CONSTRAINT "purchase_orders_approved_by_id_users_id_fkey" FOREIGN KEY ("approved_by_id") REFERENCES "identity"."users"("id");--> statement-breakpoint
ALTER TABLE "ecommerce"."return_lines" ADD CONSTRAINT "return_lines_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "ecommerce"."return_lines" ADD CONSTRAINT "return_lines_return_id_returns_id_fkey" FOREIGN KEY ("return_id") REFERENCES "ecommerce"."returns"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "ecommerce"."return_lines" ADD CONSTRAINT "return_lines_order_line_id_order_lines_id_fkey" FOREIGN KEY ("order_line_id") REFERENCES "ecommerce"."order_lines"("id");--> statement-breakpoint
ALTER TABLE "ecommerce"."returns" ADD CONSTRAINT "returns_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "ecommerce"."returns" ADD CONSTRAINT "returns_order_id_orders_id_fkey" FOREIGN KEY ("order_id") REFERENCES "ecommerce"."orders"("id");--> statement-breakpoint
ALTER TABLE "ecommerce"."stock_adjustments" ADD CONSTRAINT "stock_adjustments_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "ecommerce"."stock_adjustments" ADD CONSTRAINT "stock_adjustments_variant_id_variants_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "ecommerce"."variants"("id");--> statement-breakpoint
ALTER TABLE "ecommerce"."stock_movements" ADD CONSTRAINT "stock_movements_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "ecommerce"."stock_movements" ADD CONSTRAINT "stock_movements_variant_id_variants_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "ecommerce"."variants"("id");--> statement-breakpoint
ALTER TABLE "ecommerce"."stock_movements" ADD CONSTRAINT "stock_movements_by_id_users_id_fkey" FOREIGN KEY ("by_id") REFERENCES "identity"."users"("id");--> statement-breakpoint
ALTER TABLE "ecommerce"."suppliers" ADD CONSTRAINT "suppliers_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "ecommerce"."variants" ADD CONSTRAINT "variants_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "ecommerce"."variants" ADD CONSTRAINT "variants_product_id_products_id_fkey" FOREIGN KEY ("product_id") REFERENCES "ecommerce"."products"("id");--> statement-breakpoint
ALTER TABLE "compliance"."contract_versions" ADD CONSTRAINT "contract_versions_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "compliance"."contract_versions" ADD CONSTRAINT "contract_versions_contract_id_contracts_id_fkey" FOREIGN KEY ("contract_id") REFERENCES "compliance"."contracts"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "compliance"."contracts" ADD CONSTRAINT "contracts_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "compliance"."contracts" ADD CONSTRAINT "contracts_owner_id_users_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "identity"."users"("id");--> statement-breakpoint
ALTER TABLE "compliance"."payroll_lines" ADD CONSTRAINT "payroll_lines_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "compliance"."payroll_lines" ADD CONSTRAINT "payroll_lines_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "identity"."users"("id");--> statement-breakpoint
ALTER TABLE "compliance"."tax_obligations" ADD CONSTRAINT "tax_obligations_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "compliance"."tax_returns" ADD CONSTRAINT "tax_returns_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "compliance"."tax_returns" ADD CONSTRAINT "tax_returns_transaction_id_transactions_id_fkey" FOREIGN KEY ("transaction_id") REFERENCES "finance"."transactions"("id");--> statement-breakpoint
ALTER TABLE "compliance"."wht_certificates" ADD CONSTRAINT "wht_certificates_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "compliance"."wht_certificates" ADD CONSTRAINT "wht_certificates_bill_id_bills_id_fkey" FOREIGN KEY ("bill_id") REFERENCES "finance"."bills"("id");--> statement-breakpoint
ALTER TABLE "records"."audit_events" ADD CONSTRAINT "audit_events_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "records"."comments" ADD CONSTRAINT "comments_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "records"."comments" ADD CONSTRAINT "comments_author_id_users_id_fkey" FOREIGN KEY ("author_id") REFERENCES "identity"."users"("id");--> statement-breakpoint
ALTER TABLE "records"."document_links" ADD CONSTRAINT "document_links_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "records"."document_links" ADD CONSTRAINT "document_links_document_id_documents_id_fkey" FOREIGN KEY ("document_id") REFERENCES "records"."documents"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "records"."documents" ADD CONSTRAINT "documents_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "records"."documents" ADD CONSTRAINT "documents_uploader_id_users_id_fkey" FOREIGN KEY ("uploader_id") REFERENCES "identity"."users"("id");--> statement-breakpoint
ALTER TABLE "records"."notification_prefs" ADD CONSTRAINT "notification_prefs_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "records"."notification_prefs" ADD CONSTRAINT "notification_prefs_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "identity"."users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "records"."notifications" ADD CONSTRAINT "notifications_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "records"."notifications" ADD CONSTRAINT "notifications_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "identity"."users"("id");--> statement-breakpoint
ALTER TABLE "infra"."import_jobs" ADD CONSTRAINT "import_jobs_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "infra"."import_jobs" ADD CONSTRAINT "import_jobs_by_id_users_id_fkey" FOREIGN KEY ("by_id") REFERENCES "identity"."users"("id");--> statement-breakpoint
ALTER TABLE "infra"."import_rows" ADD CONSTRAINT "import_rows_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "infra"."import_rows" ADD CONSTRAINT "import_rows_import_job_id_import_jobs_id_fkey" FOREIGN KEY ("import_job_id") REFERENCES "infra"."import_jobs"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "infra"."search_index" ADD CONSTRAINT "search_index_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");