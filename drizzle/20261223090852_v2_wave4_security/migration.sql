SELECT infra.protect_tenant_tables();
--> statement-breakpoint
GRANT USAGE ON SCHEMA platform TO pec_app;
--> statement-breakpoint
GRANT SELECT ON platform.settings TO pec_app;
--> statement-breakpoint
GRANT SELECT, UPDATE ON platform.company_invoices TO pec_app;
