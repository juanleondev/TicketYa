CREATE TABLE "register_sale_report" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"register_sale_id" uuid NOT NULL,
	"revision" bigint NOT NULL,
	"confirmed_revision" bigint DEFAULT 0 NOT NULL,
	"next_try_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"tries" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "register_sale_report_tenant_id_key" UNIQUE("tenant_id","id")
);
--> statement-breakpoint
ALTER TABLE "register_sale_report" ADD CONSTRAINT "register_sale_report_tenant_id_company_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."company"("tenant_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "register_sale_report" ADD CONSTRAINT "register_sale_report_sale_fk" FOREIGN KEY ("tenant_id","register_sale_id") REFERENCES "public"."register_sale"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "register_sale_report_sale_idx" ON "register_sale_report" USING btree ("tenant_id","register_sale_id");--> statement-breakpoint
CREATE INDEX "register_sale_report_due_idx" ON "register_sale_report" USING btree ("tenant_id","next_try_at") WHERE "register_sale_report"."confirmed_revision" < "register_sale_report"."revision";
--> statement-breakpoint
SELECT erp_protect_table('register_sale_report');--> statement-breakpoint
-- What TicketYa has to know changes in many places: SUNAT's answers, voids, a document closed by hand. Triggers mark
-- it, so that none is forgotten. They run at the commit, so what changed is seen together with its revision, and no
-- lock is held for longer.
CREATE FUNCTION erp_report_register_sale(tenant text, sale uuid) RETURNS void LANGUAGE sql AS $$
  INSERT INTO register_sale_report AS report (id, tenant_id, register_sale_id, revision)
  VALUES (gen_random_uuid(), tenant, sale, floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint)
  ON CONFLICT (tenant_id, register_sale_id) DO UPDATE
    SET revision = greatest(report.revision + 1, excluded.revision), next_try_at = now(), tries = 0, updated_at = now();
$$;
--> statement-breakpoint
CREATE FUNCTION erp_register_sale_changed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM erp_report_register_sale(NEW.tenant_id, NEW.id);
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE FUNCTION erp_register_sale_document_changed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- A credit note is news of the document that it credits.
  PERFORM erp_report_register_sale(sale.tenant_id, sale.id) FROM register_sale sale
    WHERE sale.tenant_id = NEW.tenant_id AND sale.document_id = coalesce(NEW.affected_id, NEW.id);
  RETURN NULL;
END
$$;
--> statement-breakpoint
-- Nothing to say of a sale without a document, nor of a void whose sale has not come.
CREATE CONSTRAINT TRIGGER erp_report_added AFTER INSERT ON "register_sale" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN (NEW.status <> 'awaiting_sale' AND num_nonnulls(NEW.requested_document, NEW.document_id, NEW.voided_at) > 0)
  EXECUTE FUNCTION erp_register_sale_changed();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER erp_report_changed AFTER UPDATE ON "register_sale" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN (NEW.status <> 'awaiting_sale' AND num_nonnulls(NEW.requested_document, NEW.document_id, NEW.voided_at) > 0
    AND (OLD.status, OLD.requested_document, OLD.document_id, OLD.document_problem_detail, OLD.total, OLD.voided_at)
      IS DISTINCT FROM
      (NEW.status, NEW.requested_document, NEW.document_id, NEW.document_problem_detail, NEW.total, NEW.voided_at))
  EXECUTE FUNCTION erp_register_sale_changed();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER erp_report_credited AFTER INSERT ON "sales_document" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN (NEW.affected_id IS NOT NULL) EXECUTE FUNCTION erp_register_sale_document_changed();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER erp_report_changed AFTER UPDATE ON "sales_document" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN (OLD.status IS DISTINCT FROM NEW.status) EXECUTE FUNCTION erp_register_sale_document_changed();
--> statement-breakpoint
-- Those that were already here.
SELECT erp_report_register_sale(tenant_id, id) FROM register_sale
  WHERE status <> 'awaiting_sale' AND num_nonnulls(requested_document, document_id, voided_at) > 0;
