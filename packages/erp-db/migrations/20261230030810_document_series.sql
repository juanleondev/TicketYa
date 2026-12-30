CREATE TABLE "document_series" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"branch_id" uuid NOT NULL,
	"type" text NOT NULL,
	"series" text NOT NULL,
	"next_number" integer DEFAULT 1 NOT NULL,
	"last_number" integer,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp (3) with time zone,
	"deleted_by" text,
	CONSTRAINT "document_series_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "document_series_format_check" CHECK ("document_series"."series" ~ '^[A-Z][0-9A-Z]{3}$' and left("document_series"."series", 1) = case "document_series"."type"
        when 'factura' then 'F' when 'factura_credit_note' then 'F'
        when 'boleta' then 'B' when 'boleta_credit_note' then 'B'
        when 'despatch_guide' then 'T' else '' end),
	CONSTRAINT "document_series_number_check" CHECK ("document_series"."next_number" between 1 and 100000000 and "document_series"."last_number" >= 1),
	CONSTRAINT "document_series_last_check" CHECK ("document_series"."last_number" < "document_series"."next_number")
);
--> statement-breakpoint
ALTER TABLE "document_series" ADD CONSTRAINT "document_series_tenant_id_company_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."company"("tenant_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_series" ADD CONSTRAINT "document_series_branch_fk" FOREIGN KEY ("tenant_id","branch_id") REFERENCES "public"."branch"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "document_series_series_idx" ON "document_series" USING btree ("tenant_id","series");--> statement-breakpoint
CREATE UNIQUE INDEX "document_series_active_idx" ON "document_series" USING btree ("tenant_id","branch_id","type") WHERE "document_series"."active" and "document_series"."deleted_at" is null;--> statement-breakpoint
SELECT erp_protect_table('document_series');
--> statement-breakpoint
-- A number that was given can never be given again, whatever the code or a person at the console does.
CREATE FUNCTION erp_guard_document_series() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.last_number IS NOT NULL AND (
    NEW.last_number IS NULL OR NEW.last_number < OLD.last_number OR NEW.next_number < OLD.next_number
    OR NEW.deleted_at IS NOT NULL
    OR (NEW.id, NEW.tenant_id, NEW.branch_id, NEW.type, NEW.series)
      IS DISTINCT FROM (OLD.id, OLD.tenant_id, OLD.branch_id, OLD.type, OLD.series)
  ) THEN
    RAISE EXCEPTION 'Series % already has documents: it cannot go back, move or be deleted', OLD.series
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER erp_guard_series BEFORE UPDATE ON "document_series"
  FOR EACH ROW EXECUTE FUNCTION erp_guard_document_series();
--> statement-breakpoint
ALTER TABLE "document_series" ENABLE ALWAYS TRIGGER erp_guard_series;
