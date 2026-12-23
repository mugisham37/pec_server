SELECT infra.protect_tenant_tables();
--> statement-breakpoint
CREATE TRIGGER audit_queue_no_update BEFORE UPDATE ON records.audit_queue FOR EACH ROW EXECUTE FUNCTION records.forbid_change();
--> statement-breakpoint
CREATE TRIGGER platform_audit_append_only BEFORE UPDATE OR DELETE ON platform.audit_events FOR EACH ROW EXECUTE FUNCTION records.forbid_change();
--> statement-breakpoint
CREATE TRIGGER platform_audit_no_truncate BEFORE TRUNCATE ON platform.audit_events FOR EACH STATEMENT EXECUTE FUNCTION records.forbid_change();
