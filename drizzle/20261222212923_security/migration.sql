-- Hand-written: tenancy (RLS), ledger and audit invariants, search extensions.
CREATE EXTENSION IF NOT EXISTS pg_trgm;
--> statement-breakpoint
CREATE EXTENSION IF NOT EXISTS pgcrypto;
--> statement-breakpoint
-- Tenant transactions switch to this role (TxService); the connecting owner role bypasses RLS.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'pec_app') THEN CREATE ROLE pec_app NOLOGIN; END IF;
END $$;
--> statement-breakpoint
GRANT pec_app TO CURRENT_USER;
--> statement-breakpoint
-- Idempotent. A later migration that adds tables must end with: SELECT infra.protect_tenant_tables();
CREATE FUNCTION infra.protect_tenant_tables() RETURNS void LANGUAGE plpgsql AS $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT c.table_schema AS s, c.table_name AS t FROM information_schema.columns c
    WHERE c.column_name = 'company_id'
      AND c.table_schema IN ('identity','org','finance','operations','real_estate','events','ecommerce','compliance','records','infra')
  LOOP
    EXECUTE format('GRANT USAGE ON SCHEMA %I TO pec_app', r.s);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I.%I TO pec_app', r.s, r.t);
    EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', r.s, r.t);
    EXECUTE format('DROP POLICY IF EXISTS tenant ON %I.%I', r.s, r.t);
    EXECUTE format(
      'CREATE POLICY tenant ON %I.%I TO pec_app '
      'USING (company_id = nullif(current_setting(''app.company_id'', true), '''')::uuid) '
      'WITH CHECK (company_id = nullif(current_setting(''app.company_id'', true), '''')::uuid)', r.s, r.t);
  END LOOP;
  -- Append-only: corrections are new rows.
  REVOKE UPDATE, DELETE ON records.audit_events, finance.journal_entries, finance.journal_lines, ecommerce.stock_movements FROM pec_app;
END $$;
--> statement-breakpoint
SELECT infra.protect_tenant_tables();
--> statement-breakpoint
GRANT USAGE ON SCHEMA platform TO pec_app;
--> statement-breakpoint
GRANT SELECT ON platform.companies TO pec_app;
--> statement-breakpoint
ALTER TABLE platform.companies ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY own_company ON platform.companies FOR SELECT TO pec_app
  USING (id = nullif(current_setting('app.company_id', true), '')::uuid);
--> statement-breakpoint
-- Journal entries balance, checked at commit.
CREATE FUNCTION finance.assert_entry_balanced() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE entry uuid; n int; diff numeric;
BEGIN
  IF TG_TABLE_NAME = 'journal_entries' THEN entry := NEW.id;
  ELSIF TG_OP = 'DELETE' THEN entry := OLD.entry_id;
  ELSE entry := NEW.entry_id;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM finance.journal_entries WHERE id = entry) THEN RETURN NULL; END IF;
  SELECT count(*), coalesce(sum(debit), 0) - coalesce(sum(credit), 0) INTO n, diff
    FROM finance.journal_lines WHERE entry_id = entry;
  IF n < 2 OR diff <> 0 THEN
    RAISE EXCEPTION 'journal entry % is not balanced (lines %, difference %)', entry, n, diff;
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER journal_lines_balanced AFTER INSERT OR UPDATE OR DELETE ON finance.journal_lines
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION finance.assert_entry_balanced();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER journal_entries_balanced AFTER INSERT ON finance.journal_entries
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION finance.assert_entry_balanced();
--> statement-breakpoint
-- Locked months reject journal writes.
CREATE FUNCTION finance.assert_period_open(company uuid, day date) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM finance.month_closes
             WHERE company_id = company AND period = to_char(day, 'YYYY-MM') AND status = 'locked') THEN
    RAISE EXCEPTION 'period % is closed', to_char(day, 'YYYY-MM');
  END IF;
END $$;
--> statement-breakpoint
CREATE FUNCTION finance.check_closed_period() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'journal_entries' THEN
    IF TG_OP <> 'INSERT' THEN PERFORM finance.assert_period_open(OLD.company_id, OLD.date); END IF;
    IF TG_OP <> 'DELETE' THEN PERFORM finance.assert_period_open(NEW.company_id, NEW.date); END IF;
  ELSE
    IF TG_OP <> 'INSERT' THEN
      PERFORM finance.assert_period_open(company_id, date) FROM finance.journal_entries WHERE id = OLD.entry_id;
    END IF;
    IF TG_OP <> 'DELETE' THEN
      PERFORM finance.assert_period_open(company_id, date) FROM finance.journal_entries WHERE id = NEW.entry_id;
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER journal_entries_period BEFORE INSERT OR UPDATE OR DELETE ON finance.journal_entries
  FOR EACH ROW EXECUTE FUNCTION finance.check_closed_period();
--> statement-breakpoint
CREATE TRIGGER journal_lines_period BEFORE INSERT OR UPDATE OR DELETE ON finance.journal_lines
  FOR EACH ROW EXECUTE FUNCTION finance.check_closed_period();
--> statement-breakpoint
CREATE FUNCTION records.forbid_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME;
END $$;
--> statement-breakpoint
CREATE TRIGGER audit_events_append_only BEFORE UPDATE OR DELETE ON records.audit_events
  FOR EACH ROW EXECUTE FUNCTION records.forbid_change();
--> statement-breakpoint
CREATE TRIGGER audit_events_no_truncate BEFORE TRUNCATE ON records.audit_events
  FOR EACH STATEMENT EXECUTE FUNCTION records.forbid_change();
--> statement-breakpoint
-- Trigram indexes for name/ref search.
CREATE INDEX tenants_name_trgm ON real_estate.tenants USING gin (name gin_trgm_ops);
--> statement-breakpoint
CREATE INDEX properties_name_trgm ON real_estate.properties USING gin (name gin_trgm_ops);
--> statement-breakpoint
CREATE INDEX products_name_trgm ON ecommerce.products USING gin (name gin_trgm_ops);
--> statement-breakpoint
CREATE INDEX customers_name_trgm ON ecommerce.customers USING gin (name gin_trgm_ops);
--> statement-breakpoint
CREATE INDEX search_index_title_trgm ON infra.search_index USING gin (title gin_trgm_ops);
