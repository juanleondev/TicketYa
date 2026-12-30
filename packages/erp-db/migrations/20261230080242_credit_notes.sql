ALTER TABLE "sales_document" DROP CONSTRAINT "sales_document_type_check";--> statement-breakpoint
ALTER TABLE "sales_document" DROP CONSTRAINT "sales_document_customer_check";--> statement-breakpoint
ALTER TABLE "sales_document" ADD COLUMN "affected_id" uuid;--> statement-breakpoint
ALTER TABLE "sales_document" ADD COLUMN "reason_code" text;--> statement-breakpoint
ALTER TABLE "sales_document" ADD COLUMN "reason" text;--> statement-breakpoint
ALTER TABLE "sales_document_line" ADD COLUMN "affected_line_id" uuid;--> statement-breakpoint
ALTER TABLE "sales_document" ADD CONSTRAINT "sales_document_affected_fk" FOREIGN KEY ("tenant_id","affected_id") REFERENCES "public"."sales_document"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_document_line" ADD CONSTRAINT "sales_document_line_affected_fk" FOREIGN KEY ("tenant_id","affected_line_id") REFERENCES "public"."sales_document_line"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "sales_document_affected_idx" ON "sales_document" USING btree ("tenant_id","affected_id") WHERE "sales_document"."affected_id" is not null;--> statement-breakpoint
ALTER TABLE "sales_document" ADD CONSTRAINT "sales_document_affected_check" CHECK (num_nulls("sales_document"."affected_id", "sales_document"."reason_code", "sales_document"."reason") =
        case when "sales_document"."type" in ('factura_credit_note', 'boleta_credit_note') then 0 else 3 end);--> statement-breakpoint
ALTER TABLE "sales_document" ADD CONSTRAINT "sales_document_type_check" CHECK (left("sales_document"."series", 1) = case when "sales_document"."type" in ('factura', 'factura_credit_note') then 'F'
        when "sales_document"."type" in ('boleta', 'boleta_credit_note') then 'B' else '' end);--> statement-breakpoint
ALTER TABLE "sales_document" ADD CONSTRAINT "sales_document_customer_check" CHECK (num_nulls("sales_document"."customer_id", "sales_document"."customer_doc_type", "sales_document"."customer_doc_number", "sales_document"."customer_name") in (0, 4)
        and ("sales_document"."type" in ('boleta', 'boleta_credit_note') or ("sales_document"."customer_doc_type" is not distinct from 'ruc' and "sales_document"."customer_doc_number" ~ '^[0-9]{11}$')));--> statement-breakpoint
-- The same function as before, which now also freezes what a credit note credits, and why.
CREATE OR REPLACE FUNCTION erp_freeze_sales_document() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.id, NEW.tenant_id, NEW.branch_id, NEW.type, NEW.series_id, NEW.series, NEW.number, NEW.issued_at,
      NEW.issue_date, NEW.sold_at, NEW.issued_by, NEW.issuer_ruc, NEW.issuer_name, NEW.issuer_address, NEW.issuer_ubigeo,
      NEW.establishment_code, NEW.customer_id, NEW.customer_doc_type, NEW.customer_doc_number, NEW.customer_name,
      NEW.customer_address, NEW.currency, NEW.exchange_rate, NEW.igv_percentage, NEW.taxed, NEW.exempt, NEW.unaffected,
      NEW.igv, NEW.total, NEW.moves_stock, NEW.payment_condition, NEW.affected_id, NEW.reason_code,
      NEW.reason, NEW.created_at)
    IS DISTINCT FROM
     (OLD.id, OLD.tenant_id, OLD.branch_id, OLD.type, OLD.series_id, OLD.series, OLD.number, OLD.issued_at,
      OLD.issue_date, OLD.sold_at, OLD.issued_by, OLD.issuer_ruc, OLD.issuer_name, OLD.issuer_address, OLD.issuer_ubigeo,
      OLD.establishment_code, OLD.customer_id, OLD.customer_doc_type, OLD.customer_doc_number, OLD.customer_name,
      OLD.customer_address, OLD.currency, OLD.exchange_rate, OLD.igv_percentage, OLD.taxed, OLD.exempt, OLD.unaffected,
      OLD.igv, OLD.total, OLD.moves_stock, OLD.payment_condition, OLD.affected_id, OLD.reason_code,
      OLD.reason, OLD.created_at)
  THEN
    RAISE EXCEPTION 'Document %-% cannot be edited: void it or issue a credit note', OLD.series, OLD.number
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END
$$;
