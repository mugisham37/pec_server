DROP TABLE "identity"."backup_codes";--> statement-breakpoint
DROP TABLE "identity"."totp_secrets";--> statement-breakpoint
DROP TABLE "identity"."trusted_devices";--> statement-breakpoint
DROP INDEX "identity"."sessions_trusted_device_id_index";--> statement-breakpoint
ALTER TABLE "platform"."sessions" DROP COLUMN "mfa";--> statement-breakpoint
ALTER TABLE "platform"."platform_users" DROP COLUMN "totp_secret_enc";--> statement-breakpoint
ALTER TABLE "platform"."platform_users" DROP COLUMN "totp_pending_secret_enc";--> statement-breakpoint
ALTER TABLE "platform"."platform_users" DROP COLUMN "totp_confirmed_at";--> statement-breakpoint
ALTER TABLE "platform"."platform_users" DROP COLUMN "totp_last_step";--> statement-breakpoint
ALTER TABLE "platform"."platform_users" DROP COLUMN "backup_code_hashes";--> statement-breakpoint
ALTER TABLE "identity"."sessions" DROP COLUMN "trusted";--> statement-breakpoint
ALTER TABLE "identity"."sessions" DROP COLUMN "trusted_device_id";--> statement-breakpoint
ALTER TABLE "identity"."sessions" DROP COLUMN "mfa";--> statement-breakpoint
ALTER TABLE "identity"."users" DROP COLUMN "mfa";