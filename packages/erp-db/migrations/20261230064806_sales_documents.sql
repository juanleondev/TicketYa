CREATE TABLE "sales_document" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"branch_id" uuid NOT NULL,
	"type" text NOT NULL,
	"series_id" uuid NOT NULL,
	"series" text NOT NULL,
	"number" integer NOT NULL,
	"issued_at" timestamp (3) with time zone NOT NULL,
	"issue_date" date NOT NULL,
	"sold_at" timestamp (3) with time zone NOT NULL,
	"issued_by" text,
	"issuer_ruc" text NOT NULL,
	"issuer_name" text NOT NULL,
	"issuer_address" text,
	"issuer_ubigeo" text,
	"establishment_code" text NOT NULL,
	"customer_id" uuid,
	"customer_doc_type" text,
	"customer_doc_number" text,
	"customer_name" text,
	"customer_address" text,
	"currency" text NOT NULL,
	"exchange_rate" numeric(6, 3),
	"igv_percentage" numeric(4, 2) NOT NULL,
	"taxed" numeric(14, 2) NOT NULL,
	"exempt" numeric(14, 2) NOT NULL,
	"unaffected" numeric(14, 2) NOT NULL,
	"igv" numeric(14, 2) NOT NULL,
	"total" numeric(14, 2) NOT NULL,
	"moves_stock" boolean NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sales_document_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "sales_document_type_check" CHECK (left("sales_document"."series", 1) = case "sales_document"."type" when 'factura' then 'F' when 'boleta' then 'B' else '' end),
	CONSTRAINT "sales_document_number_check" CHECK ("sales_document"."number" between 1 and 99999999),
	CONSTRAINT "sales_document_customer_check" CHECK (num_nulls("sales_document"."customer_id", "sales_document"."customer_doc_type", "sales_document"."customer_doc_number", "sales_document"."customer_name") in (0, 4)
        and ("sales_document"."type" = 'boleta' or ("sales_document"."customer_doc_type" is not distinct from 'ruc' and "sales_document"."customer_doc_number" ~ '^[0-9]{11}$'))),
	CONSTRAINT "sales_document_currency_check" CHECK ("sales_document"."currency" in ('PEN', 'USD') and ("sales_document"."currency" = 'PEN') = ("sales_document"."exchange_rate" is null) and "sales_document"."exchange_rate" > 0),
	CONSTRAINT "sales_document_total_check" CHECK (least("sales_document"."taxed", "sales_document"."exempt", "sales_document"."unaffected", "sales_document"."igv") >= 0 and "sales_document"."total" > 0
        and "sales_document"."taxed" + "sales_document"."exempt" + "sales_document"."unaffected" + "sales_document"."igv" = "sales_document"."total"),
	CONSTRAINT "sales_document_status_check" CHECK ("sales_document"."status" in ('pending', 'sending', 'processing', 'unknown', 'needs_fix', 'conflict', 'accepted', 'rejected', 'expired', 'cancelled', 'superseded', 'voided'))
);
--> statement-breakpoint
CREATE TABLE "sales_document_line" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"document_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"product_id" uuid,
	"code" text,
	"sunat_code" text,
	"description" text NOT NULL,
	"unit_name" text NOT NULL,
	"unit_sunat_code" text NOT NULL,
	"igv_type" text NOT NULL,
	"quantity" numeric(14, 4) NOT NULL,
	"unit_price" numeric(18, 7) NOT NULL,
	"unit_value" numeric(18, 7) NOT NULL,
	"value" numeric(14, 2) NOT NULL,
	"igv" numeric(14, 2) NOT NULL,
	"total" numeric(14, 2) NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sales_document_line_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "sales_document_line_igv_check" CHECK ("sales_document_line"."igv_type" in ('taxed', 'exempt', 'unaffected') and ("sales_document_line"."igv_type" = 'taxed') = ("sales_document_line"."igv" > 0)),
	CONSTRAINT "sales_document_line_amount_check" CHECK ("sales_document_line"."position" > 0 and "sales_document_line"."quantity" > 0 and "sales_document_line"."unit_price" > 0 and "sales_document_line"."value" > 0 and "sales_document_line"."value" + "sales_document_line"."igv" = "sales_document_line"."total")
);
--> statement-breakpoint
ALTER TABLE "sales_document" ADD CONSTRAINT "sales_document_tenant_id_company_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."company"("tenant_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_document" ADD CONSTRAINT "sales_document_branch_fk" FOREIGN KEY ("tenant_id","branch_id") REFERENCES "public"."branch"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_document" ADD CONSTRAINT "sales_document_series_fk" FOREIGN KEY ("tenant_id","series_id") REFERENCES "public"."document_series"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_document" ADD CONSTRAINT "sales_document_customer_fk" FOREIGN KEY ("tenant_id","customer_id") REFERENCES "public"."party"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_document_line" ADD CONSTRAINT "sales_document_line_tenant_id_company_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."company"("tenant_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_document_line" ADD CONSTRAINT "sales_document_line_document_fk" FOREIGN KEY ("tenant_id","document_id") REFERENCES "public"."sales_document"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_document_line" ADD CONSTRAINT "sales_document_line_product_fk" FOREIGN KEY ("tenant_id","product_id") REFERENCES "public"."product"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "sales_document_number_idx" ON "sales_document" USING btree ("tenant_id","series","number");--> statement-breakpoint
CREATE INDEX "sales_document_customer_idx" ON "sales_document" USING btree ("tenant_id","customer_id");--> statement-breakpoint
CREATE INDEX "sales_document_unresolved_idx" ON "sales_document" USING btree ("tenant_id","status","branch_id") WHERE "sales_document"."status" in ('pending', 'sending', 'processing', 'unknown', 'needs_fix', 'conflict');--> statement-breakpoint
CREATE UNIQUE INDEX "sales_document_line_position_idx" ON "sales_document_line" USING btree ("tenant_id","document_id","position");--> statement-breakpoint
CREATE INDEX "sales_document_line_product_idx" ON "sales_document_line" USING btree ("tenant_id","product_id");--> statement-breakpoint
SELECT erp_protect_ledger('sales_document_line');
--> statement-breakpoint
SELECT erp_protect_table('sales_document');
--> statement-breakpoint
-- What a document says never changes, whatever the code or a person at the console does.
CREATE FUNCTION erp_freeze_sales_document() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.id, NEW.tenant_id, NEW.branch_id, NEW.type, NEW.series_id, NEW.series, NEW.number, NEW.issued_at,
      NEW.issue_date, NEW.sold_at, NEW.issued_by, NEW.issuer_ruc, NEW.issuer_name, NEW.issuer_address, NEW.issuer_ubigeo,
      NEW.establishment_code, NEW.customer_id, NEW.customer_doc_type, NEW.customer_doc_number, NEW.customer_name,
      NEW.customer_address, NEW.currency, NEW.exchange_rate, NEW.igv_percentage, NEW.taxed, NEW.exempt, NEW.unaffected,
      NEW.igv, NEW.total, NEW.moves_stock, NEW.created_at)
    IS DISTINCT FROM
     (OLD.id, OLD.tenant_id, OLD.branch_id, OLD.type, OLD.series_id, OLD.series, OLD.number, OLD.issued_at,
      OLD.issue_date, OLD.sold_at, OLD.issued_by, OLD.issuer_ruc, OLD.issuer_name, OLD.issuer_address, OLD.issuer_ubigeo,
      OLD.establishment_code, OLD.customer_id, OLD.customer_doc_type, OLD.customer_doc_number, OLD.customer_name,
      OLD.customer_address, OLD.currency, OLD.exchange_rate, OLD.igv_percentage, OLD.taxed, OLD.exempt, OLD.unaffected,
      OLD.igv, OLD.total, OLD.moves_stock, OLD.created_at)
  THEN
    RAISE EXCEPTION 'Document %-% cannot be edited: void it or issue a credit note', OLD.series, OLD.number
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER erp_freeze_document BEFORE UPDATE ON "sales_document"
  FOR EACH ROW EXECUTE FUNCTION erp_freeze_sales_document();
--> statement-breakpoint
ALTER TABLE "sales_document" ENABLE ALWAYS TRIGGER erp_freeze_document;
