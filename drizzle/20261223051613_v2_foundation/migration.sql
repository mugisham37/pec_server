CREATE SCHEMA "comms";
--> statement-breakpoint
CREATE SCHEMA "locations";
--> statement-breakpoint
CREATE SCHEMA "stock";
--> statement-breakpoint
CREATE SCHEMA "commerce";
--> statement-breakpoint
CREATE SCHEMA "templates";
--> statement-breakpoint
CREATE SCHEMA "work";
--> statement-breakpoint
CREATE SCHEMA "analytics";
--> statement-breakpoint
CREATE TYPE "comms_channel" AS ENUM('sms', 'email', 'whatsapp', 'in-app');--> statement-breakpoint
CREATE TYPE "comms_language" AS ENUM('en', 'rw', 'fr');--> statement-breakpoint
CREATE TYPE "message_status" AS ENUM('queued', 'sent', 'delivered', 'failed');--> statement-breakpoint
CREATE TYPE "location_kind" AS ENUM('site', 'building', 'block', 'floor', 'unit', 'warehouse', 'shop', 'bin', 'venue', 'zone', 'section', 'row', 'seat', 'table', 'gate');--> statement-breakpoint
CREATE TYPE "stock_count_status" AS ENUM('planned', 'counting', 'variance', 'posted', 'cancelled');--> statement-breakpoint
CREATE TYPE "serial_status" AS ENUM('in-stock', 'sold', 'removed');--> statement-breakpoint
CREATE TYPE "stock_transfer_status" AS ENUM('requested', 'dispatched', 'received', 'cancelled');--> statement-breakpoint
CREATE TYPE "checkout_kind" AS ENUM('shop', 'ticket');--> statement-breakpoint
CREATE TYPE "checkout_status" AS ENUM('pending', 'paid', 'expired', 'failed');--> statement-breakpoint
CREATE TYPE "hold_kind" AS ENUM('stock', 'ticket', 'seat');--> statement-breakpoint
CREATE TYPE "hold_status" AS ENUM('active', 'converted', 'released', 'expired');--> statement-breakpoint
CREATE TYPE "promo_kind" AS ENUM('percent', 'amount', 'bxgy', 'bundle', 'free-delivery');--> statement-breakpoint
CREATE TYPE "redemption_status" AS ENUM('reserved', 'redeemed', 'released');--> statement-breakpoint
CREATE TYPE "sellable_type" AS ENUM('variant', 'ticket-type');--> statement-breakpoint
CREATE TYPE "consent_channel" AS ENUM('sms', 'email', 'whatsapp', 'phone');--> statement-breakpoint
CREATE TYPE "party_account_status" AS ENUM('invited', 'active', 'disabled');--> statement-breakpoint
CREATE TYPE "party_kind" AS ENUM('person', 'company');--> statement-breakpoint
CREATE TYPE "party_role" AS ENUM('tenant', 'landlord', 'buyer', 'customer', 'business-customer', 'supplier', 'contractor', 'artist', 'promoter', 'sponsor', 'vendor', 'agent');--> statement-breakpoint
CREATE TYPE "party_role_status" AS ENUM('active', 'inactive');--> statement-breakpoint
CREATE TYPE "party_status" AS ENUM('active', 'merged', 'anonymised');--> statement-breakpoint
CREATE TYPE "payment_direction" AS ENUM('in', 'out');--> statement-breakpoint
CREATE TYPE "payment_intent_method" AS ENUM('momo', 'airtel', 'card', 'bank', 'cash', 'manual');--> statement-breakpoint
CREATE TYPE "payment_purpose" AS ENUM('rent-invoice', 'ticket-order', 'shop-order', 'deposit', 'payout', 'refund', 'invoice', 'other');--> statement-breakpoint
CREATE TYPE "payment_intent_status" AS ENUM('created', 'pending', 'succeeded', 'failed', 'expired', 'cancelled');--> statement-breakpoint
CREATE TYPE "provider_mode" AS ENUM('sim', 'sandbox', 'live');--> statement-breakpoint
CREATE TYPE "sign_method" AS ENUM('typed', 'drawn', 'otp');--> statement-breakpoint
CREATE TYPE "template_kind" AS ENUM('lease', 'addendum', 'notice', 'management-agreement', 'artist-contract', 'offer-letter', 'statement', 'receipt', 'deposit-settlement', 'condition-report', 'generic');--> statement-breakpoint
CREATE TYPE "support_channel" AS ENUM('web', 'account', 'email', 'phone', 'whatsapp', 'walk-in');--> statement-breakpoint
CREATE TYPE "work_priority" AS ENUM('low', 'medium', 'high', 'urgent');--> statement-breakpoint
CREATE TYPE "work_status" AS ENUM('open', 'assigned', 'in-progress', 'blocked', 'done', 'cancelled');--> statement-breakpoint
CREATE TYPE "work_type" AS ENUM('maintenance', 'inspection', 'event-task', 'run-of-show', 'stock-count', 'delivery', 'support', 'preventive', 'generic');--> statement-breakpoint
ALTER TYPE "doc_type" ADD VALUE 'stock-transfer';--> statement-breakpoint
ALTER TYPE "doc_type" ADD VALUE 'stock-count';--> statement-breakpoint
ALTER TYPE "stock_reason" ADD VALUE 'transfer';--> statement-breakpoint
CREATE TABLE "comms"."comm_preferences" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"party_id" uuid,
	"user_id" uuid,
	"channel" "comms_channel" NOT NULL,
	"opt_out" boolean DEFAULT true NOT NULL,
	CONSTRAINT "comm_preferences_company_id_party_id_channel_unique" UNIQUE("company_id","party_id","channel"),
	CONSTRAINT "comm_preferences_company_id_user_id_channel_unique" UNIQUE("company_id","user_id","channel")
);
--> statement-breakpoint
CREATE TABLE "comms"."message_templates" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"event_key" text NOT NULL,
	"channel" "comms_channel" NOT NULL,
	"language" "comms_language" DEFAULT 'en'::"comms_language" NOT NULL,
	"subject" text DEFAULT '' NOT NULL,
	"body" text NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	CONSTRAINT "message_templates_company_id_event_key_channel_language_unique" UNIQUE("company_id","event_key","channel","language")
);
--> statement-breakpoint
CREATE TABLE "comms"."messages" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"party_id" uuid,
	"user_id" uuid,
	"event_key" text NOT NULL,
	"channel" "comms_channel" NOT NULL,
	"language" "comms_language" DEFAULT 'en'::"comms_language" NOT NULL,
	"to" text,
	"subject" text DEFAULT '' NOT NULL,
	"body" text NOT NULL,
	"status" "message_status" DEFAULT 'queued'::"message_status" NOT NULL,
	"provider" text,
	"provider_ref" text,
	"error" text,
	"entity_type" text,
	"entity_id" uuid,
	"sent_at" timestamp with time zone,
	"delivered_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "locations"."locations" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"parent_id" uuid,
	"kind" "location_kind" NOT NULL,
	"name" text NOT NULL,
	"code" text,
	"capacity" integer,
	"attrs" jsonb DEFAULT '{}' NOT NULL,
	"sort" integer DEFAULT 0 NOT NULL,
	"archived_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "stock"."batches" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"variant_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"code" text NOT NULL,
	"expires_on" date,
	"qty" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "batches_variant_id_location_id_code_unique" UNIQUE("variant_id","location_id","code")
);
--> statement-breakpoint
CREATE TABLE "stock"."serials" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"variant_id" uuid NOT NULL,
	"location_id" uuid,
	"serial" text NOT NULL,
	"status" "serial_status" DEFAULT 'in-stock'::"serial_status" NOT NULL,
	"source_id" uuid,
	CONSTRAINT "serials_company_id_variant_id_serial_unique" UNIQUE("company_id","variant_id","serial")
);
--> statement-breakpoint
CREATE TABLE "stock"."stock_count_lines" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"count_id" uuid NOT NULL,
	"variant_id" uuid NOT NULL,
	"expected" integer,
	"counted" integer,
	CONSTRAINT "stock_count_lines_count_id_variant_id_unique" UNIQUE("count_id","variant_id")
);
--> statement-breakpoint
CREATE TABLE "stock"."stock_counts" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"ref" text NOT NULL,
	"location_id" uuid NOT NULL,
	"status" "stock_count_status" DEFAULT 'planned'::"stock_count_status" NOT NULL,
	"note" text,
	"approved_by_id" uuid,
	"posted_at" timestamp with time zone,
	CONSTRAINT "stock_counts_company_id_ref_unique" UNIQUE("company_id","ref")
);
--> statement-breakpoint
CREATE TABLE "stock"."stock_levels" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"variant_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"on_hand" integer DEFAULT 0 NOT NULL,
	"reserved" integer DEFAULT 0 NOT NULL,
	"avg_cost" bigint DEFAULT 0 NOT NULL,
	"reorder_point" integer,
	"reorder_qty" integer,
	CONSTRAINT "stock_levels_variant_id_location_id_unique" UNIQUE("variant_id","location_id")
);
--> statement-breakpoint
CREATE TABLE "stock"."stock_transfer_lines" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"transfer_id" uuid NOT NULL,
	"variant_id" uuid NOT NULL,
	"qty" integer NOT NULL,
	"unit_cost" bigint,
	"received_qty" integer
);
--> statement-breakpoint
CREATE TABLE "stock"."stock_transfers" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"ref" text NOT NULL,
	"from_id" uuid NOT NULL,
	"to_id" uuid NOT NULL,
	"status" "stock_transfer_status" DEFAULT 'requested'::"stock_transfer_status" NOT NULL,
	"note" text,
	"dispatched_at" timestamp with time zone,
	"received_at" timestamp with time zone,
	CONSTRAINT "stock_transfers_company_id_ref_unique" UNIQUE("company_id","ref")
);
--> statement-breakpoint
CREATE TABLE "commerce"."checkout_orders" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"order_ref" text NOT NULL,
	"kind" "checkout_kind" NOT NULL,
	"order_id" uuid NOT NULL,
	"token" text NOT NULL,
	"channel" text NOT NULL,
	"party_id" uuid,
	"amount" bigint NOT NULL,
	"intent_id" text,
	"status" "checkout_status" DEFAULT 'pending'::"checkout_status" NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "checkout_orders_company_id_kind_order_ref_unique" UNIQUE("company_id","kind","order_ref"),
	CONSTRAINT "checkout_orders_company_id_token_unique" UNIQUE("company_id","token")
);
--> statement-breakpoint
CREATE TABLE "commerce"."holds" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"token" text NOT NULL,
	"kind" "hold_kind" NOT NULL,
	"ref_id" uuid NOT NULL,
	"ticket_type_id" uuid,
	"event_id" uuid,
	"location_id" uuid,
	"qty" integer NOT NULL,
	"status" "hold_status" DEFAULT 'active'::"hold_status" NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"order_ref" text
);
--> statement-breakpoint
CREATE TABLE "commerce"."price_list_items" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"price_list_id" uuid NOT NULL,
	"type" "sellable_type" NOT NULL,
	"sellable_id" uuid NOT NULL,
	"price" bigint NOT NULL,
	"min_qty" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "price_list_items_price_list_id_type_sellable_id_min_qty_unique" UNIQUE("price_list_id","type","sellable_id","min_qty")
);
--> statement-breakpoint
CREATE TABLE "commerce"."price_list_parties" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"price_list_id" uuid NOT NULL,
	"party_id" uuid NOT NULL,
	CONSTRAINT "price_list_parties_price_list_id_party_id_unique" UNIQUE("price_list_id","party_id")
);
--> statement-breakpoint
CREATE TABLE "commerce"."price_lists" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"name" text NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"starts_at" timestamp with time zone,
	"ends_at" timestamp with time zone,
	"priority" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "price_lists_company_id_name_unique" UNIQUE("company_id","name")
);
--> statement-breakpoint
CREATE TABLE "commerce"."promotion_redemptions" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"promotion_id" uuid NOT NULL,
	"buyer_key" text NOT NULL,
	"order_ref" text NOT NULL,
	"amount" bigint NOT NULL,
	"status" "redemption_status" DEFAULT 'reserved'::"redemption_status" NOT NULL
);
--> statement-breakpoint
CREATE TABLE "commerce"."promotions" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"name" text NOT NULL,
	"code" text,
	"kind" "promo_kind" NOT NULL,
	"value" bigint DEFAULT 0 NOT NULL,
	"buy_qty" integer,
	"get_qty" integer,
	"scope" jsonb DEFAULT '{}' NOT NULL,
	"min_spend" bigint,
	"limit_per_party" integer,
	"limit_total" integer,
	"starts_at" timestamp with time zone,
	"ends_at" timestamp with time zone,
	"active" boolean DEFAULT true NOT NULL,
	CONSTRAINT "promotions_company_id_code_unique" UNIQUE("company_id","code")
);
--> statement-breakpoint
CREATE TABLE "identity"."consents" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"party_id" uuid NOT NULL,
	"channel" "consent_channel" NOT NULL,
	"purpose" text DEFAULT 'marketing' NOT NULL,
	"granted" boolean NOT NULL,
	"at" timestamp with time zone NOT NULL,
	"source" text NOT NULL,
	CONSTRAINT "consents_party_id_channel_purpose_unique" UNIQUE("party_id","channel","purpose")
);
--> statement-breakpoint
CREATE TABLE "identity"."otp_codes" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"identifier_bidx" text NOT NULL,
	"party_id" uuid,
	"purpose" text DEFAULT 'sign-in' NOT NULL,
	"code_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"consumed_at" timestamp with time zone,
	"ip" text
);
--> statement-breakpoint
CREATE TABLE "identity"."parties" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"kind" "party_kind" DEFAULT 'person'::"party_kind" NOT NULL,
	"name" text NOT NULL,
	"phone_enc" text,
	"phone_bidx" text,
	"email_enc" text,
	"email_bidx" text,
	"national_id_enc" text,
	"national_id_bidx" text,
	"tin" text,
	"language" text DEFAULT 'en' NOT NULL,
	"status" "party_status" DEFAULT 'active'::"party_status" NOT NULL,
	"merged_into_id" uuid,
	"anonymised_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "identity"."party_accounts" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"party_id" uuid NOT NULL UNIQUE,
	"status" "party_account_status" DEFAULT 'invited'::"party_account_status" NOT NULL,
	"invited_at" timestamp with time zone,
	"last_sign_in_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "identity"."party_addresses" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"party_id" uuid NOT NULL,
	"label" text DEFAULT 'home' NOT NULL,
	"line" text NOT NULL,
	"sector" text,
	"district" text,
	"is_primary" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE "identity"."party_contacts" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"party_id" uuid NOT NULL,
	"name" text NOT NULL,
	"title" text,
	"phone_enc" text,
	"phone_bidx" text,
	"email_enc" text,
	"email_bidx" text
);
--> statement-breakpoint
CREATE TABLE "identity"."party_roles" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"party_id" uuid NOT NULL,
	"role" "party_role" NOT NULL,
	"status" "party_role_status" DEFAULT 'active'::"party_role_status" NOT NULL,
	"details" jsonb DEFAULT '{}' NOT NULL,
	CONSTRAINT "party_roles_party_id_role_unique" UNIQUE("party_id","role")
);
--> statement-breakpoint
CREATE TABLE "identity"."party_sessions" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"account_id" uuid NOT NULL,
	"party_id" uuid NOT NULL,
	"token_hash" text NOT NULL UNIQUE,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"ip" text,
	"user_agent" text
);
--> statement-breakpoint
CREATE TABLE "finance"."payment_attempts" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"intent_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"provider_ref" text,
	"status" "payment_intent_status" DEFAULT 'pending'::"payment_intent_status" NOT NULL,
	"error" text
);
--> statement-breakpoint
CREATE TABLE "finance"."payment_intents" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"purpose" "payment_purpose" NOT NULL,
	"subject_type" text NOT NULL,
	"subject_id" uuid,
	"amount" bigint NOT NULL,
	"currency" text DEFAULT 'RWF' NOT NULL,
	"party_id" uuid,
	"method" "payment_intent_method" NOT NULL,
	"direction" "payment_direction" NOT NULL,
	"status" "payment_intent_status" DEFAULT 'created'::"payment_intent_status" NOT NULL,
	"provider" text,
	"provider_ref" text,
	"account_id" uuid,
	"expires_at" timestamp with time zone,
	"metadata" jsonb DEFAULT '{}' NOT NULL,
	"fee" bigint DEFAULT 0 NOT NULL,
	"succeeded_at" timestamp with time zone,
	"applied_at" timestamp with time zone,
	"apply_error" text
);
--> statement-breakpoint
CREATE TABLE "finance"."provider_calls" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"provider" text NOT NULL,
	"operation" text NOT NULL,
	"ok" boolean NOT NULL,
	"ms" integer NOT NULL,
	"error" text,
	"reference" text
);
--> statement-breakpoint
CREATE TABLE "finance"."provider_events" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid,
	"provider" text NOT NULL,
	"dedupe_key" text NOT NULL,
	"signature_ok" boolean NOT NULL,
	"attempt_id" uuid,
	"headers" jsonb NOT NULL,
	"raw" text NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"processed_at" timestamp with time zone,
	CONSTRAINT "provider_events_provider_dedupe_key_unique" UNIQUE("provider","dedupe_key")
);
--> statement-breakpoint
CREATE TABLE "finance"."provider_settings" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"capability" text NOT NULL,
	"provider" text NOT NULL,
	"mode" "provider_mode" DEFAULT 'sim'::"provider_mode" NOT NULL,
	"credentials" text,
	"enabled" boolean DEFAULT true NOT NULL,
	CONSTRAINT "provider_settings_company_id_capability_provider_unique" UNIQUE("company_id","capability","provider")
);
--> statement-breakpoint
CREATE TABLE "finance"."refunds" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"intent_id" uuid NOT NULL,
	"refund_intent_id" uuid NOT NULL,
	"amount" bigint NOT NULL,
	"reason" text NOT NULL,
	"status" "payment_intent_status" DEFAULT 'pending'::"payment_intent_status" NOT NULL
);
--> statement-breakpoint
CREATE TABLE "templates"."document_templates" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"kind" "template_kind" NOT NULL,
	"name" text NOT NULL,
	"body" text NOT NULL,
	"variables" jsonb DEFAULT '[]' NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	CONSTRAINT "document_templates_company_id_name_unique" UNIQUE("company_id","name")
);
--> statement-breakpoint
CREATE TABLE "templates"."signatures" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"document_id" uuid NOT NULL,
	"party_id" uuid,
	"signer_user_id" uuid,
	"signer_name" text NOT NULL,
	"method" "sign_method",
	"signed_at" timestamp with time zone,
	"ip" text,
	"document_hash" text,
	"image_key" text,
	"hash" text
);
--> statement-breakpoint
CREATE TABLE "work"."support_tickets" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"ref" text NOT NULL,
	"work_item_id" uuid NOT NULL,
	"party_id" uuid,
	"subject" text NOT NULL,
	"body" text NOT NULL,
	"channel" "support_channel" NOT NULL,
	"contact_name" text,
	"contact_email" text,
	"contact_phone" text,
	CONSTRAINT "support_tickets_company_id_ref_unique" UNIQUE("company_id","ref")
);
--> statement-breakpoint
CREATE TABLE "work"."work_items" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"type" "work_type" NOT NULL,
	"title" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"department_id" "department",
	"assignee_user_id" uuid,
	"party_id" uuid,
	"due_at" timestamp with time zone,
	"sla_due_at" timestamp with time zone,
	"status" "work_status" DEFAULT 'open'::"work_status" NOT NULL,
	"priority" "work_priority" DEFAULT 'medium'::"work_priority" NOT NULL,
	"location_id" uuid,
	"checklist" jsonb DEFAULT '[]' NOT NULL,
	"photos" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"time_spent_minutes" integer DEFAULT 0 NOT NULL,
	"entity_type" text,
	"entity_id" uuid,
	"completed_at" timestamp with time zone,
	CONSTRAINT "work_items_company_id_entity_type_entity_id_unique" UNIQUE("company_id","entity_type","entity_id")
);
--> statement-breakpoint
CREATE TABLE "analytics"."kpi_snapshots" (
	"id" uuid PRIMARY KEY,
	"company_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"business" "department" NOT NULL,
	"metric" text NOT NULL,
	"date" date NOT NULL,
	"value" numeric NOT NULL,
	"dims" jsonb DEFAULT '{}' NOT NULL,
	CONSTRAINT "kpi_snapshots_company_id_business_metric_date_dims_unique" UNIQUE("company_id","business","metric","date","dims")
);
--> statement-breakpoint
ALTER TABLE "real_estate"."landlords" ADD COLUMN "party_id" uuid;--> statement-breakpoint
ALTER TABLE "real_estate"."maintenance_tickets" ADD COLUMN "work_item_id" uuid;--> statement-breakpoint
ALTER TABLE "real_estate"."tenants" ADD COLUMN "party_id" uuid;--> statement-breakpoint
ALTER TABLE "real_estate"."units" ADD COLUMN "location_id" uuid;--> statement-breakpoint
ALTER TABLE "events"."event_tasks" ADD COLUMN "work_item_id" uuid;--> statement-breakpoint
ALTER TABLE "events"."events" ADD COLUMN "waiting_room_size" integer;--> statement-breakpoint
ALTER TABLE "events"."ticket_sales" ADD COLUMN "party_id" uuid;--> statement-breakpoint
ALTER TABLE "events"."venues" ADD COLUMN "location_id" uuid;--> statement-breakpoint
ALTER TABLE "ecommerce"."customers" ADD COLUMN "party_id" uuid;--> statement-breakpoint
ALTER TABLE "ecommerce"."stock_movements" ADD COLUMN "location_id" uuid;--> statement-breakpoint
ALTER TABLE "ecommerce"."stock_movements" ADD COLUMN "unit_cost" bigint;--> statement-breakpoint
ALTER TABLE "ecommerce"."suppliers" ADD COLUMN "party_id" uuid;--> statement-breakpoint
CREATE INDEX "landlords_party_id_index" ON "real_estate"."landlords" ("party_id");--> statement-breakpoint
CREATE INDEX "maintenance_tickets_work_item_id_index" ON "real_estate"."maintenance_tickets" ("work_item_id");--> statement-breakpoint
CREATE INDEX "tenants_party_id_index" ON "real_estate"."tenants" ("party_id");--> statement-breakpoint
CREATE INDEX "units_location_id_index" ON "real_estate"."units" ("location_id");--> statement-breakpoint
CREATE INDEX "event_tasks_work_item_id_index" ON "events"."event_tasks" ("work_item_id");--> statement-breakpoint
CREATE INDEX "ticket_sales_party_id_index" ON "events"."ticket_sales" ("party_id");--> statement-breakpoint
CREATE INDEX "venues_location_id_index" ON "events"."venues" ("location_id");--> statement-breakpoint
CREATE INDEX "customers_party_id_index" ON "ecommerce"."customers" ("party_id");--> statement-breakpoint
CREATE INDEX "stock_movements_location_id_index" ON "ecommerce"."stock_movements" ("location_id");--> statement-breakpoint
CREATE INDEX "stock_movements_company_id_source_id_index" ON "ecommerce"."stock_movements" ("company_id","source_id");--> statement-breakpoint
CREATE INDEX "suppliers_party_id_index" ON "ecommerce"."suppliers" ("party_id");--> statement-breakpoint
CREATE INDEX "comm_preferences_company_id_created_at_index" ON "comms"."comm_preferences" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "comm_preferences_party_id_index" ON "comms"."comm_preferences" ("party_id");--> statement-breakpoint
CREATE INDEX "comm_preferences_user_id_index" ON "comms"."comm_preferences" ("user_id");--> statement-breakpoint
CREATE INDEX "message_templates_company_id_created_at_index" ON "comms"."message_templates" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "messages_company_id_status_created_at_index" ON "comms"."messages" ("company_id","status","created_at");--> statement-breakpoint
CREATE INDEX "messages_party_id_index" ON "comms"."messages" ("party_id");--> statement-breakpoint
CREATE INDEX "messages_user_id_index" ON "comms"."messages" ("user_id");--> statement-breakpoint
CREATE INDEX "messages_entity_id_index" ON "comms"."messages" ("entity_id");--> statement-breakpoint
CREATE INDEX "messages_company_id_entity_type_entity_id_index" ON "comms"."messages" ("company_id","entity_type","entity_id");--> statement-breakpoint
CREATE INDEX "messages_provider_ref_index" ON "comms"."messages" ("provider_ref");--> statement-breakpoint
CREATE INDEX "locations_company_id_created_at_index" ON "locations"."locations" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "locations_parent_id_index" ON "locations"."locations" ("parent_id");--> statement-breakpoint
CREATE INDEX "locations_company_id_kind_index" ON "locations"."locations" ("company_id","kind");--> statement-breakpoint
CREATE UNIQUE INDEX "locations_code_idx" ON "locations"."locations" ("company_id","parent_id","code") WHERE archived_at is null and code is not null;--> statement-breakpoint
CREATE INDEX "batches_company_id_created_at_index" ON "stock"."batches" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "batches_variant_id_index" ON "stock"."batches" ("variant_id");--> statement-breakpoint
CREATE INDEX "batches_location_id_index" ON "stock"."batches" ("location_id");--> statement-breakpoint
CREATE INDEX "batches_company_id_expires_on_index" ON "stock"."batches" ("company_id","expires_on");--> statement-breakpoint
CREATE INDEX "serials_company_id_status_created_at_index" ON "stock"."serials" ("company_id","status","created_at");--> statement-breakpoint
CREATE INDEX "serials_variant_id_index" ON "stock"."serials" ("variant_id");--> statement-breakpoint
CREATE INDEX "serials_location_id_index" ON "stock"."serials" ("location_id");--> statement-breakpoint
CREATE INDEX "serials_source_id_index" ON "stock"."serials" ("source_id");--> statement-breakpoint
CREATE INDEX "stock_count_lines_company_id_created_at_index" ON "stock"."stock_count_lines" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "stock_count_lines_count_id_index" ON "stock"."stock_count_lines" ("count_id");--> statement-breakpoint
CREATE INDEX "stock_count_lines_variant_id_index" ON "stock"."stock_count_lines" ("variant_id");--> statement-breakpoint
CREATE INDEX "stock_counts_company_id_status_created_at_index" ON "stock"."stock_counts" ("company_id","status","created_at");--> statement-breakpoint
CREATE INDEX "stock_counts_location_id_index" ON "stock"."stock_counts" ("location_id");--> statement-breakpoint
CREATE INDEX "stock_counts_approved_by_id_index" ON "stock"."stock_counts" ("approved_by_id");--> statement-breakpoint
CREATE INDEX "stock_levels_company_id_created_at_index" ON "stock"."stock_levels" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "stock_levels_variant_id_index" ON "stock"."stock_levels" ("variant_id");--> statement-breakpoint
CREATE INDEX "stock_levels_location_id_index" ON "stock"."stock_levels" ("location_id");--> statement-breakpoint
CREATE INDEX "stock_transfer_lines_company_id_created_at_index" ON "stock"."stock_transfer_lines" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "stock_transfer_lines_transfer_id_index" ON "stock"."stock_transfer_lines" ("transfer_id");--> statement-breakpoint
CREATE INDEX "stock_transfer_lines_variant_id_index" ON "stock"."stock_transfer_lines" ("variant_id");--> statement-breakpoint
CREATE INDEX "stock_transfers_company_id_status_created_at_index" ON "stock"."stock_transfers" ("company_id","status","created_at");--> statement-breakpoint
CREATE INDEX "stock_transfers_from_id_index" ON "stock"."stock_transfers" ("from_id");--> statement-breakpoint
CREATE INDEX "stock_transfers_to_id_index" ON "stock"."stock_transfers" ("to_id");--> statement-breakpoint
CREATE INDEX "checkout_orders_company_id_status_created_at_index" ON "commerce"."checkout_orders" ("company_id","status","created_at");--> statement-breakpoint
CREATE INDEX "checkout_orders_order_id_index" ON "commerce"."checkout_orders" ("order_id");--> statement-breakpoint
CREATE INDEX "checkout_orders_party_id_index" ON "commerce"."checkout_orders" ("party_id");--> statement-breakpoint
CREATE INDEX "checkout_orders_intent_id_index" ON "commerce"."checkout_orders" ("intent_id");--> statement-breakpoint
CREATE INDEX "checkout_orders_company_id_status_expires_at_index" ON "commerce"."checkout_orders" ("company_id","status","expires_at");--> statement-breakpoint
CREATE INDEX "holds_company_id_status_created_at_index" ON "commerce"."holds" ("company_id","status","created_at");--> statement-breakpoint
CREATE INDEX "holds_ref_id_index" ON "commerce"."holds" ("ref_id");--> statement-breakpoint
CREATE INDEX "holds_ticket_type_id_index" ON "commerce"."holds" ("ticket_type_id");--> statement-breakpoint
CREATE INDEX "holds_event_id_index" ON "commerce"."holds" ("event_id");--> statement-breakpoint
CREATE INDEX "holds_location_id_index" ON "commerce"."holds" ("location_id");--> statement-breakpoint
CREATE INDEX "holds_company_id_token_index" ON "commerce"."holds" ("company_id","token");--> statement-breakpoint
CREATE INDEX "holds_company_id_ref_id_status_index" ON "commerce"."holds" ("company_id","ref_id","status");--> statement-breakpoint
CREATE INDEX "holds_company_id_status_expires_at_index" ON "commerce"."holds" ("company_id","status","expires_at");--> statement-breakpoint
CREATE INDEX "price_list_items_company_id_created_at_index" ON "commerce"."price_list_items" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "price_list_items_price_list_id_index" ON "commerce"."price_list_items" ("price_list_id");--> statement-breakpoint
CREATE INDEX "price_list_items_sellable_id_index" ON "commerce"."price_list_items" ("sellable_id");--> statement-breakpoint
CREATE INDEX "price_list_parties_company_id_created_at_index" ON "commerce"."price_list_parties" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "price_list_parties_price_list_id_index" ON "commerce"."price_list_parties" ("price_list_id");--> statement-breakpoint
CREATE INDEX "price_list_parties_party_id_index" ON "commerce"."price_list_parties" ("party_id");--> statement-breakpoint
CREATE INDEX "price_lists_company_id_created_at_index" ON "commerce"."price_lists" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "promotion_redemptions_company_id_status_created_at_index" ON "commerce"."promotion_redemptions" ("company_id","status","created_at");--> statement-breakpoint
CREATE INDEX "promotion_redemptions_promotion_id_index" ON "commerce"."promotion_redemptions" ("promotion_id");--> statement-breakpoint
CREATE INDEX "promotion_redemptions_promotion_id_buyer_key_index" ON "commerce"."promotion_redemptions" ("promotion_id","buyer_key");--> statement-breakpoint
CREATE INDEX "promotion_redemptions_company_id_order_ref_index" ON "commerce"."promotion_redemptions" ("company_id","order_ref");--> statement-breakpoint
CREATE INDEX "promotions_company_id_created_at_index" ON "commerce"."promotions" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "consents_company_id_created_at_index" ON "identity"."consents" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "consents_party_id_index" ON "identity"."consents" ("party_id");--> statement-breakpoint
CREATE INDEX "otp_codes_company_id_created_at_index" ON "identity"."otp_codes" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "otp_codes_party_id_index" ON "identity"."otp_codes" ("party_id");--> statement-breakpoint
CREATE INDEX "otp_codes_company_id_identifier_bidx_created_at_index" ON "identity"."otp_codes" ("company_id","identifier_bidx","created_at");--> statement-breakpoint
CREATE INDEX "otp_codes_company_id_ip_created_at_index" ON "identity"."otp_codes" ("company_id","ip","created_at");--> statement-breakpoint
CREATE INDEX "otp_codes_code_hash_index" ON "identity"."otp_codes" ("code_hash");--> statement-breakpoint
CREATE INDEX "parties_company_id_status_created_at_index" ON "identity"."parties" ("company_id","status","created_at");--> statement-breakpoint
CREATE INDEX "parties_merged_into_id_index" ON "identity"."parties" ("merged_into_id");--> statement-breakpoint
CREATE INDEX "parties_company_id_phone_bidx_index" ON "identity"."parties" ("company_id","phone_bidx");--> statement-breakpoint
CREATE INDEX "parties_company_id_email_bidx_index" ON "identity"."parties" ("company_id","email_bidx");--> statement-breakpoint
CREATE INDEX "parties_company_id_tin_index" ON "identity"."parties" ("company_id","tin");--> statement-breakpoint
CREATE INDEX "parties_company_id_national_id_bidx_index" ON "identity"."parties" ("company_id","national_id_bidx");--> statement-breakpoint
CREATE INDEX "party_accounts_company_id_status_created_at_index" ON "identity"."party_accounts" ("company_id","status","created_at");--> statement-breakpoint
CREATE INDEX "party_accounts_party_id_index" ON "identity"."party_accounts" ("party_id");--> statement-breakpoint
CREATE INDEX "party_addresses_company_id_created_at_index" ON "identity"."party_addresses" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "party_addresses_party_id_index" ON "identity"."party_addresses" ("party_id");--> statement-breakpoint
CREATE INDEX "party_contacts_company_id_created_at_index" ON "identity"."party_contacts" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "party_contacts_party_id_index" ON "identity"."party_contacts" ("party_id");--> statement-breakpoint
CREATE INDEX "party_roles_company_id_status_created_at_index" ON "identity"."party_roles" ("company_id","status","created_at");--> statement-breakpoint
CREATE INDEX "party_roles_party_id_index" ON "identity"."party_roles" ("party_id");--> statement-breakpoint
CREATE INDEX "party_roles_company_id_role_index" ON "identity"."party_roles" ("company_id","role");--> statement-breakpoint
CREATE INDEX "party_sessions_company_id_created_at_index" ON "identity"."party_sessions" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "party_sessions_account_id_index" ON "identity"."party_sessions" ("account_id");--> statement-breakpoint
CREATE INDEX "party_sessions_party_id_index" ON "identity"."party_sessions" ("party_id");--> statement-breakpoint
CREATE INDEX "payment_attempts_company_id_status_created_at_index" ON "finance"."payment_attempts" ("company_id","status","created_at");--> statement-breakpoint
CREATE INDEX "payment_attempts_intent_id_index" ON "finance"."payment_attempts" ("intent_id");--> statement-breakpoint
CREATE INDEX "payment_intents_company_id_status_created_at_index" ON "finance"."payment_intents" ("company_id","status","created_at");--> statement-breakpoint
CREATE INDEX "payment_intents_subject_id_index" ON "finance"."payment_intents" ("subject_id");--> statement-breakpoint
CREATE INDEX "payment_intents_party_id_index" ON "finance"."payment_intents" ("party_id");--> statement-breakpoint
CREATE INDEX "payment_intents_account_id_index" ON "finance"."payment_intents" ("account_id");--> statement-breakpoint
CREATE INDEX "payment_intents_company_id_purpose_subject_id_index" ON "finance"."payment_intents" ("company_id","purpose","subject_id");--> statement-breakpoint
CREATE UNIQUE INDEX "payment_intents_one_out_idx" ON "finance"."payment_intents" ("company_id","purpose","subject_id") WHERE direction = 'out' and status in ('created', 'pending');--> statement-breakpoint
CREATE INDEX "provider_calls_company_id_created_at_index" ON "finance"."provider_calls" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "provider_events_company_id_received_at_index" ON "finance"."provider_events" ("company_id","received_at");--> statement-breakpoint
CREATE INDEX "provider_events_attempt_id_index" ON "finance"."provider_events" ("attempt_id");--> statement-breakpoint
CREATE INDEX "provider_settings_company_id_created_at_index" ON "finance"."provider_settings" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "refunds_company_id_status_created_at_index" ON "finance"."refunds" ("company_id","status","created_at");--> statement-breakpoint
CREATE INDEX "refunds_intent_id_index" ON "finance"."refunds" ("intent_id");--> statement-breakpoint
CREATE INDEX "refunds_refund_intent_id_index" ON "finance"."refunds" ("refund_intent_id");--> statement-breakpoint
CREATE INDEX "document_templates_company_id_created_at_index" ON "templates"."document_templates" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "signatures_company_id_created_at_index" ON "templates"."signatures" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "signatures_document_id_index" ON "templates"."signatures" ("document_id");--> statement-breakpoint
CREATE INDEX "signatures_party_id_index" ON "templates"."signatures" ("party_id");--> statement-breakpoint
CREATE INDEX "signatures_signer_user_id_index" ON "templates"."signatures" ("signer_user_id");--> statement-breakpoint
CREATE INDEX "support_tickets_company_id_created_at_index" ON "work"."support_tickets" ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "support_tickets_work_item_id_index" ON "work"."support_tickets" ("work_item_id");--> statement-breakpoint
CREATE INDEX "support_tickets_party_id_index" ON "work"."support_tickets" ("party_id");--> statement-breakpoint
CREATE INDEX "work_items_company_id_status_created_at_index" ON "work"."work_items" ("company_id","status","created_at");--> statement-breakpoint
CREATE INDEX "work_items_department_id_index" ON "work"."work_items" ("department_id");--> statement-breakpoint
CREATE INDEX "work_items_assignee_user_id_index" ON "work"."work_items" ("assignee_user_id");--> statement-breakpoint
CREATE INDEX "work_items_party_id_index" ON "work"."work_items" ("party_id");--> statement-breakpoint
CREATE INDEX "work_items_location_id_index" ON "work"."work_items" ("location_id");--> statement-breakpoint
CREATE INDEX "work_items_entity_id_index" ON "work"."work_items" ("entity_id");--> statement-breakpoint
CREATE INDEX "work_items_company_id_assignee_user_id_status_index" ON "work"."work_items" ("company_id","assignee_user_id","status");--> statement-breakpoint
CREATE INDEX "kpi_snapshots_company_id_metric_date_index" ON "analytics"."kpi_snapshots" ("company_id","metric","date");--> statement-breakpoint
ALTER TABLE "real_estate"."landlords" ADD CONSTRAINT "landlords_party_id_parties_id_fkey" FOREIGN KEY ("party_id") REFERENCES "identity"."parties"("id");--> statement-breakpoint
ALTER TABLE "real_estate"."tenants" ADD CONSTRAINT "tenants_party_id_parties_id_fkey" FOREIGN KEY ("party_id") REFERENCES "identity"."parties"("id");--> statement-breakpoint
ALTER TABLE "real_estate"."units" ADD CONSTRAINT "units_location_id_locations_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"."locations"("id");--> statement-breakpoint
ALTER TABLE "events"."ticket_sales" ADD CONSTRAINT "ticket_sales_party_id_parties_id_fkey" FOREIGN KEY ("party_id") REFERENCES "identity"."parties"("id");--> statement-breakpoint
ALTER TABLE "events"."venues" ADD CONSTRAINT "venues_location_id_locations_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"."locations"("id");--> statement-breakpoint
ALTER TABLE "ecommerce"."customers" ADD CONSTRAINT "customers_party_id_parties_id_fkey" FOREIGN KEY ("party_id") REFERENCES "identity"."parties"("id");--> statement-breakpoint
ALTER TABLE "ecommerce"."stock_movements" ADD CONSTRAINT "stock_movements_location_id_locations_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"."locations"("id");--> statement-breakpoint
ALTER TABLE "ecommerce"."suppliers" ADD CONSTRAINT "suppliers_party_id_parties_id_fkey" FOREIGN KEY ("party_id") REFERENCES "identity"."parties"("id");--> statement-breakpoint
ALTER TABLE "comms"."comm_preferences" ADD CONSTRAINT "comm_preferences_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "comms"."message_templates" ADD CONSTRAINT "message_templates_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "comms"."messages" ADD CONSTRAINT "messages_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "locations"."locations" ADD CONSTRAINT "locations_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "locations"."locations" ADD CONSTRAINT "locations_parent_id_locations_id_fkey" FOREIGN KEY ("parent_id") REFERENCES "locations"."locations"("id");--> statement-breakpoint
ALTER TABLE "stock"."batches" ADD CONSTRAINT "batches_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "stock"."batches" ADD CONSTRAINT "batches_variant_id_variants_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "ecommerce"."variants"("id");--> statement-breakpoint
ALTER TABLE "stock"."batches" ADD CONSTRAINT "batches_location_id_locations_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"."locations"("id");--> statement-breakpoint
ALTER TABLE "stock"."serials" ADD CONSTRAINT "serials_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "stock"."serials" ADD CONSTRAINT "serials_variant_id_variants_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "ecommerce"."variants"("id");--> statement-breakpoint
ALTER TABLE "stock"."serials" ADD CONSTRAINT "serials_location_id_locations_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"."locations"("id");--> statement-breakpoint
ALTER TABLE "stock"."stock_count_lines" ADD CONSTRAINT "stock_count_lines_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "stock"."stock_count_lines" ADD CONSTRAINT "stock_count_lines_count_id_stock_counts_id_fkey" FOREIGN KEY ("count_id") REFERENCES "stock"."stock_counts"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "stock"."stock_count_lines" ADD CONSTRAINT "stock_count_lines_variant_id_variants_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "ecommerce"."variants"("id");--> statement-breakpoint
ALTER TABLE "stock"."stock_counts" ADD CONSTRAINT "stock_counts_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "stock"."stock_counts" ADD CONSTRAINT "stock_counts_location_id_locations_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"."locations"("id");--> statement-breakpoint
ALTER TABLE "stock"."stock_levels" ADD CONSTRAINT "stock_levels_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "stock"."stock_levels" ADD CONSTRAINT "stock_levels_variant_id_variants_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "ecommerce"."variants"("id");--> statement-breakpoint
ALTER TABLE "stock"."stock_levels" ADD CONSTRAINT "stock_levels_location_id_locations_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"."locations"("id");--> statement-breakpoint
ALTER TABLE "stock"."stock_transfer_lines" ADD CONSTRAINT "stock_transfer_lines_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "stock"."stock_transfer_lines" ADD CONSTRAINT "stock_transfer_lines_transfer_id_stock_transfers_id_fkey" FOREIGN KEY ("transfer_id") REFERENCES "stock"."stock_transfers"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "stock"."stock_transfer_lines" ADD CONSTRAINT "stock_transfer_lines_variant_id_variants_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "ecommerce"."variants"("id");--> statement-breakpoint
ALTER TABLE "stock"."stock_transfers" ADD CONSTRAINT "stock_transfers_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "stock"."stock_transfers" ADD CONSTRAINT "stock_transfers_from_id_locations_id_fkey" FOREIGN KEY ("from_id") REFERENCES "locations"."locations"("id");--> statement-breakpoint
ALTER TABLE "stock"."stock_transfers" ADD CONSTRAINT "stock_transfers_to_id_locations_id_fkey" FOREIGN KEY ("to_id") REFERENCES "locations"."locations"("id");--> statement-breakpoint
ALTER TABLE "commerce"."checkout_orders" ADD CONSTRAINT "checkout_orders_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "commerce"."holds" ADD CONSTRAINT "holds_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "commerce"."price_list_items" ADD CONSTRAINT "price_list_items_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "commerce"."price_list_items" ADD CONSTRAINT "price_list_items_price_list_id_price_lists_id_fkey" FOREIGN KEY ("price_list_id") REFERENCES "commerce"."price_lists"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "commerce"."price_list_parties" ADD CONSTRAINT "price_list_parties_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "commerce"."price_list_parties" ADD CONSTRAINT "price_list_parties_price_list_id_price_lists_id_fkey" FOREIGN KEY ("price_list_id") REFERENCES "commerce"."price_lists"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "commerce"."price_lists" ADD CONSTRAINT "price_lists_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "commerce"."promotion_redemptions" ADD CONSTRAINT "promotion_redemptions_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "commerce"."promotion_redemptions" ADD CONSTRAINT "promotion_redemptions_promotion_id_promotions_id_fkey" FOREIGN KEY ("promotion_id") REFERENCES "commerce"."promotions"("id");--> statement-breakpoint
ALTER TABLE "commerce"."promotions" ADD CONSTRAINT "promotions_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "identity"."consents" ADD CONSTRAINT "consents_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "identity"."consents" ADD CONSTRAINT "consents_party_id_parties_id_fkey" FOREIGN KEY ("party_id") REFERENCES "identity"."parties"("id");--> statement-breakpoint
ALTER TABLE "identity"."otp_codes" ADD CONSTRAINT "otp_codes_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "identity"."otp_codes" ADD CONSTRAINT "otp_codes_party_id_parties_id_fkey" FOREIGN KEY ("party_id") REFERENCES "identity"."parties"("id");--> statement-breakpoint
ALTER TABLE "identity"."parties" ADD CONSTRAINT "parties_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "identity"."party_accounts" ADD CONSTRAINT "party_accounts_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "identity"."party_accounts" ADD CONSTRAINT "party_accounts_party_id_parties_id_fkey" FOREIGN KEY ("party_id") REFERENCES "identity"."parties"("id");--> statement-breakpoint
ALTER TABLE "identity"."party_addresses" ADD CONSTRAINT "party_addresses_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "identity"."party_addresses" ADD CONSTRAINT "party_addresses_party_id_parties_id_fkey" FOREIGN KEY ("party_id") REFERENCES "identity"."parties"("id");--> statement-breakpoint
ALTER TABLE "identity"."party_contacts" ADD CONSTRAINT "party_contacts_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "identity"."party_contacts" ADD CONSTRAINT "party_contacts_party_id_parties_id_fkey" FOREIGN KEY ("party_id") REFERENCES "identity"."parties"("id");--> statement-breakpoint
ALTER TABLE "identity"."party_roles" ADD CONSTRAINT "party_roles_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "identity"."party_roles" ADD CONSTRAINT "party_roles_party_id_parties_id_fkey" FOREIGN KEY ("party_id") REFERENCES "identity"."parties"("id");--> statement-breakpoint
ALTER TABLE "identity"."party_sessions" ADD CONSTRAINT "party_sessions_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "identity"."party_sessions" ADD CONSTRAINT "party_sessions_account_id_party_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "identity"."party_accounts"("id");--> statement-breakpoint
ALTER TABLE "identity"."party_sessions" ADD CONSTRAINT "party_sessions_party_id_parties_id_fkey" FOREIGN KEY ("party_id") REFERENCES "identity"."parties"("id");--> statement-breakpoint
ALTER TABLE "finance"."payment_attempts" ADD CONSTRAINT "payment_attempts_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "finance"."payment_attempts" ADD CONSTRAINT "payment_attempts_intent_id_payment_intents_id_fkey" FOREIGN KEY ("intent_id") REFERENCES "finance"."payment_intents"("id");--> statement-breakpoint
ALTER TABLE "finance"."payment_intents" ADD CONSTRAINT "payment_intents_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "finance"."payment_intents" ADD CONSTRAINT "payment_intents_account_id_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "finance"."accounts"("id");--> statement-breakpoint
ALTER TABLE "finance"."provider_calls" ADD CONSTRAINT "provider_calls_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "finance"."provider_events" ADD CONSTRAINT "provider_events_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "finance"."provider_events" ADD CONSTRAINT "provider_events_attempt_id_payment_attempts_id_fkey" FOREIGN KEY ("attempt_id") REFERENCES "finance"."payment_attempts"("id");--> statement-breakpoint
ALTER TABLE "finance"."provider_settings" ADD CONSTRAINT "provider_settings_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "finance"."refunds" ADD CONSTRAINT "refunds_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "finance"."refunds" ADD CONSTRAINT "refunds_intent_id_payment_intents_id_fkey" FOREIGN KEY ("intent_id") REFERENCES "finance"."payment_intents"("id");--> statement-breakpoint
ALTER TABLE "finance"."refunds" ADD CONSTRAINT "refunds_refund_intent_id_payment_intents_id_fkey" FOREIGN KEY ("refund_intent_id") REFERENCES "finance"."payment_intents"("id");--> statement-breakpoint
ALTER TABLE "templates"."document_templates" ADD CONSTRAINT "document_templates_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "templates"."signatures" ADD CONSTRAINT "signatures_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "templates"."signatures" ADD CONSTRAINT "signatures_document_id_documents_id_fkey" FOREIGN KEY ("document_id") REFERENCES "records"."documents"("id");--> statement-breakpoint
ALTER TABLE "work"."support_tickets" ADD CONSTRAINT "support_tickets_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "work"."support_tickets" ADD CONSTRAINT "support_tickets_work_item_id_work_items_id_fkey" FOREIGN KEY ("work_item_id") REFERENCES "work"."work_items"("id");--> statement-breakpoint
ALTER TABLE "work"."work_items" ADD CONSTRAINT "work_items_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");--> statement-breakpoint
ALTER TABLE "work"."work_items" ADD CONSTRAINT "work_items_assignee_user_id_users_id_fkey" FOREIGN KEY ("assignee_user_id") REFERENCES "identity"."users"("id");--> statement-breakpoint
ALTER TABLE "analytics"."kpi_snapshots" ADD CONSTRAINT "kpi_snapshots_company_id_companies_id_fkey" FOREIGN KEY ("company_id") REFERENCES "platform"."companies"("id");