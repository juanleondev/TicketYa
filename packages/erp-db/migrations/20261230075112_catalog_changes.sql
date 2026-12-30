-- What TicketYa asks for: products changed since the last time it asked. Each row keeps the
-- transaction that changed it last. Unlike a counter, it needs no lock to be safe: a reader stops
-- at the oldest transaction still open (`pg_snapshot_xmin`), so none can commit behind its cursor.
-- The columns are not in the Drizzle schema because the app must never write them.
CREATE FUNCTION erp_mark_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.changed_xid := pg_current_xact_id();
  RETURN NEW;
END
$$;
--> statement-breakpoint
ALTER TABLE "product" ADD COLUMN "changed_xid" xid8 NOT NULL DEFAULT pg_current_xact_id();
--> statement-breakpoint
ALTER TABLE "product_family" ADD COLUMN "changed_xid" xid8 NOT NULL DEFAULT pg_current_xact_id();
--> statement-breakpoint
ALTER TABLE "brand" ADD COLUMN "changed_xid" xid8 NOT NULL DEFAULT pg_current_xact_id();
--> statement-breakpoint
ALTER TABLE "unit" ADD COLUMN "changed_xid" xid8 NOT NULL DEFAULT pg_current_xact_id();
--> statement-breakpoint
-- Only what the registers get. The cost is left out: they must not even notice that it changed.
CREATE TRIGGER erp_mark_change BEFORE UPDATE ON "product" FOR EACH ROW
  WHEN ((OLD.sku, OLD.code, OLD.previous_code, OLD.barcode, OLD.name, OLD.family_id, OLD.brand_id, OLD.unit_id,
      OLD.list_price, OLD.active, OLD.deleted_at)
    IS DISTINCT FROM (NEW.sku, NEW.code, NEW.previous_code, NEW.barcode, NEW.name, NEW.family_id, NEW.brand_id,
      NEW.unit_id, NEW.list_price, NEW.active, NEW.deleted_at))
  EXECUTE FUNCTION erp_mark_change();
--> statement-breakpoint
CREATE TRIGGER erp_mark_change BEFORE UPDATE ON "product_family" FOR EACH ROW
  WHEN (OLD.name IS DISTINCT FROM NEW.name) EXECUTE FUNCTION erp_mark_change();
--> statement-breakpoint
CREATE TRIGGER erp_mark_change BEFORE UPDATE ON "brand" FOR EACH ROW
  WHEN (OLD.name IS DISTINCT FROM NEW.name) EXECUTE FUNCTION erp_mark_change();
--> statement-breakpoint
CREATE TRIGGER erp_mark_change BEFORE UPDATE ON "unit" FOR EACH ROW
  WHEN (OLD.name IS DISTINCT FROM NEW.name) EXECUTE FUNCTION erp_mark_change();
