CREATE TABLE "despatch_guide" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"branch_id" uuid NOT NULL,
	"series_id" uuid NOT NULL,
	"series" text NOT NULL,
	"number" integer NOT NULL,
	"issued_at" timestamp (3) with time zone NOT NULL,
	"issue_date" date NOT NULL,
	"issued_by" text,
	"issuer_ruc" text NOT NULL,
	"issuer_name" text NOT NULL,
	"issuer_address" text,
	"issuer_ubigeo" text,
	"establishment_code" text NOT NULL,
	"reason" text NOT NULL,
	"reason_text" text,
	"recipient_id" uuid NOT NULL,
	"recipient_doc_type" text NOT NULL,
	"recipient_doc_number" text NOT NULL,
	"recipient_name" text NOT NULL,
	"sales_document_id" uuid,
	"transport_date" date NOT NULL,
	"transport" jsonb NOT NULL,
	"gross_weight" numeric(15, 3) NOT NULL,
	"weight_unit" text NOT NULL,
	"packages" integer NOT NULL,
	"origin_address" text NOT NULL,
	"origin_ubigeo" text NOT NULL,
	"destination_address" text NOT NULL,
	"destination_ubigeo" text NOT NULL,
	"note" text,
	"moves_stock" boolean NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"send_next_at" timestamp (3) with time zone DEFAULT now(),
	"send_tries" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "despatch_guide_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "despatch_guide_number_check" CHECK (left("despatch_guide"."series", 1) = 'T' and "despatch_guide"."number" between 1 and 99999999),
	CONSTRAINT "despatch_guide_reason_check" CHECK ("despatch_guide"."reason" in ('sale', 'other') and ("despatch_guide"."reason" = 'other') = ("despatch_guide"."reason_text" is not null)
        and ("despatch_guide"."reason" = 'sale' or "despatch_guide"."sales_document_id" is null)),
	CONSTRAINT "despatch_guide_transport_check" CHECK (coalesce("despatch_guide"."transport" ->> 'kind' in ('private', 'private_light', 'public'), false)
        and "despatch_guide"."transport_date" >= "despatch_guide"."issue_date" and "despatch_guide"."gross_weight" > 0 and "despatch_guide"."weight_unit" in ('KGM', 'TNE') and "despatch_guide"."packages" > 0),
	CONSTRAINT "despatch_guide_places_check" CHECK ("despatch_guide"."origin_ubigeo" ~ '^[0-9]{6}$' and "despatch_guide"."destination_ubigeo" ~ '^[0-9]{6}$'),
	CONSTRAINT "despatch_guide_status_check" CHECK ("despatch_guide"."status" in ('pending', 'sending', 'processing', 'unknown', 'needs_fix', 'conflict', 'accepted', 'rejected', 'expired', 'cancelled', 'superseded', 'voided'))
);
--> statement-breakpoint
CREATE TABLE "despatch_guide_line" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"guide_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"product_id" uuid,
	"code" text,
	"sunat_code" text,
	"description" text NOT NULL,
	"unit_name" text NOT NULL,
	"unit_sunat_code" text NOT NULL,
	"quantity" numeric(14, 4) NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "despatch_guide_line_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "despatch_guide_line_quantity_check" CHECK ("despatch_guide_line"."position" > 0 and "despatch_guide_line"."quantity" > 0)
);
--> statement-breakpoint
ALTER TABLE "despatch_guide" ADD CONSTRAINT "despatch_guide_tenant_id_company_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."company"("tenant_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "despatch_guide" ADD CONSTRAINT "despatch_guide_branch_fk" FOREIGN KEY ("tenant_id","branch_id") REFERENCES "public"."branch"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "despatch_guide" ADD CONSTRAINT "despatch_guide_series_fk" FOREIGN KEY ("tenant_id","series_id") REFERENCES "public"."document_series"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "despatch_guide" ADD CONSTRAINT "despatch_guide_recipient_fk" FOREIGN KEY ("tenant_id","recipient_id") REFERENCES "public"."party"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "despatch_guide" ADD CONSTRAINT "despatch_guide_sales_document_fk" FOREIGN KEY ("tenant_id","sales_document_id") REFERENCES "public"."sales_document"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "despatch_guide_line" ADD CONSTRAINT "despatch_guide_line_tenant_id_company_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."company"("tenant_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "despatch_guide_line" ADD CONSTRAINT "despatch_guide_line_guide_fk" FOREIGN KEY ("tenant_id","guide_id") REFERENCES "public"."despatch_guide"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "despatch_guide_line" ADD CONSTRAINT "despatch_guide_line_product_fk" FOREIGN KEY ("tenant_id","product_id") REFERENCES "public"."product"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "despatch_guide_number_idx" ON "despatch_guide" USING btree ("tenant_id","series","number");--> statement-breakpoint
CREATE INDEX "despatch_guide_issued_idx" ON "despatch_guide" USING btree ("tenant_id","issued_at","id");--> statement-breakpoint
CREATE INDEX "despatch_guide_recipient_idx" ON "despatch_guide" USING btree ("tenant_id","recipient_id");--> statement-breakpoint
CREATE INDEX "despatch_guide_sales_document_idx" ON "despatch_guide" USING btree ("tenant_id","sales_document_id");--> statement-breakpoint
CREATE INDEX "despatch_guide_send_idx" ON "despatch_guide" USING btree ("send_next_at") WHERE "despatch_guide"."send_next_at" is not null;--> statement-breakpoint
CREATE INDEX "despatch_guide_unresolved_idx" ON "despatch_guide" USING btree ("tenant_id","status","branch_id") WHERE "despatch_guide"."status" in ('pending', 'sending', 'processing', 'unknown', 'needs_fix', 'conflict');--> statement-breakpoint
CREATE UNIQUE INDEX "despatch_guide_line_position_idx" ON "despatch_guide_line" USING btree ("tenant_id","guide_id","position");--> statement-breakpoint
CREATE INDEX "despatch_guide_line_product_idx" ON "despatch_guide_line" USING btree ("tenant_id","product_id");--> statement-breakpoint
SELECT erp_protect_table('despatch_guide');
--> statement-breakpoint
SELECT erp_protect_ledger('despatch_guide_line');
--> statement-breakpoint
CREATE FUNCTION erp_freeze_despatch_guide() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF to_jsonb(NEW) - '{status,send_next_at,send_tries,updated_at}'::text[]
    IS DISTINCT FROM to_jsonb(OLD) - '{status,send_next_at,send_tries,updated_at}'::text[]
  THEN
    RAISE EXCEPTION 'A despatch guide is never edited, only voided' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER erp_freeze_document BEFORE UPDATE ON "despatch_guide"
  FOR EACH ROW EXECUTE FUNCTION erp_freeze_despatch_guide();
--> statement-breakpoint
ALTER TABLE "despatch_guide" ENABLE ALWAYS TRIGGER erp_freeze_document;
