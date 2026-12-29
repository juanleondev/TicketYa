-- No data may ever be lost: every table rejects DELETE and TRUNCATE, and ledgers also UPDATE.
-- Attach one of the two in the migration that creates a table:
--   SELECT erp_protect_table('product');
--   SELECT erp_protect_ledger('stock_movement');
CREATE FUNCTION erp_reject_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is not allowed on "%": %', TG_OP, TG_TABLE_NAME,
    CASE TG_OP WHEN 'UPDATE' THEN 'it is append-only, add a reversing row' ELSE 'use soft delete' END
    USING ERRCODE = 'restrict_violation';
END
$$;
--> statement-breakpoint
-- Statement triggers, so they also cover foreign key actions and statements that match no row.
-- ENABLE ALWAYS keeps them on under session_replication_role = replica.
CREATE FUNCTION erp_protect_table(target regclass) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE format('CREATE TRIGGER erp_no_delete BEFORE DELETE OR TRUNCATE ON %s
    FOR EACH STATEMENT EXECUTE FUNCTION erp_reject_change()', target);
  EXECUTE format('ALTER TABLE %s ENABLE ALWAYS TRIGGER erp_no_delete', target);
END
$$;
--> statement-breakpoint
CREATE FUNCTION erp_protect_ledger(target regclass) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM erp_protect_table(target);
  EXECUTE format('CREATE TRIGGER erp_no_update BEFORE UPDATE ON %s
    FOR EACH STATEMENT EXECUTE FUNCTION erp_reject_change()', target);
  EXECUTE format('ALTER TABLE %s ENABLE ALWAYS TRIGGER erp_no_update', target);
END
$$;
