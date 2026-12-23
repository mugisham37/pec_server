-- V2: protect every tenant table in every app schema (new schemas included), not a fixed list.
CREATE OR REPLACE FUNCTION infra.protect_tenant_tables() RETURNS void LANGUAGE plpgsql AS $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT c.table_schema AS s, c.table_name AS t FROM information_schema.columns c
    JOIN information_schema.tables tb ON tb.table_schema = c.table_schema AND tb.table_name = c.table_name AND tb.table_type = 'BASE TABLE'
    WHERE c.column_name = 'company_id'
      AND c.table_schema NOT IN ('platform','nest_outbox','public','pg_catalog','information_schema','drizzle')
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
  REVOKE UPDATE, DELETE ON records.audit_events, finance.journal_entries, finance.journal_lines, ecommerce.stock_movements FROM pec_app;
END $$;
--> statement-breakpoint
SELECT infra.protect_tenant_tables();
