CREATE TABLE "receivable" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"branch_id" uuid NOT NULL,
	"document_id" uuid NOT NULL,
	"customer_id" uuid,
	"currency" text NOT NULL,
	"exchange_rate" numeric(6, 3),
	"amount" numeric(14, 2) NOT NULL,
	"paid" numeric(14, 2) NOT NULL,
	"due_date" date NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "receivable_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "receivable_amount_check" CHECK ("receivable"."amount" > 0 and "receivable"."paid" between 0 and "receivable"."amount"),
	CONSTRAINT "receivable_customer_check" CHECK ("receivable"."customer_id" is not null or "receivable"."paid" = "receivable"."amount"),
	CONSTRAINT "receivable_currency_check" CHECK ("receivable"."currency" in ('PEN', 'USD') and ("receivable"."currency" = 'PEN') = ("receivable"."exchange_rate" is null))
);
--> statement-breakpoint
CREATE TABLE "receivable_instalment" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"receivable_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"amount" numeric(14, 2) NOT NULL,
	"due_date" date NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "receivable_instalment_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "receivable_instalment_amount_check" CHECK ("receivable_instalment"."position" > 0 and "receivable_instalment"."amount" > 0)
);
--> statement-breakpoint
CREATE TABLE "receivable_payment" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"receivable_id" uuid NOT NULL,
	"method" text NOT NULL,
	"amount" numeric(14, 2) NOT NULL,
	"reference" text,
	"paid_at" timestamp (3) with time zone NOT NULL,
	"user_id" text,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "receivable_payment_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "receivable_payment_check" CHECK ("receivable_payment"."amount" > 0 and "receivable_payment"."method" in ('cash', 'wallet', 'card', 'transfer', 'other'))
);
--> statement-breakpoint
ALTER TABLE "sales_document" ADD COLUMN "payment_condition" text DEFAULT 'cash' NOT NULL;--> statement-breakpoint
ALTER TABLE "receivable" ADD CONSTRAINT "receivable_tenant_id_company_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."company"("tenant_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "receivable" ADD CONSTRAINT "receivable_branch_fk" FOREIGN KEY ("tenant_id","branch_id") REFERENCES "public"."branch"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "receivable" ADD CONSTRAINT "receivable_document_fk" FOREIGN KEY ("tenant_id","document_id") REFERENCES "public"."sales_document"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "receivable" ADD CONSTRAINT "receivable_customer_fk" FOREIGN KEY ("tenant_id","customer_id") REFERENCES "public"."party"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "receivable_instalment" ADD CONSTRAINT "receivable_instalment_tenant_id_company_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."company"("tenant_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "receivable_instalment" ADD CONSTRAINT "receivable_instalment_receivable_fk" FOREIGN KEY ("tenant_id","receivable_id") REFERENCES "public"."receivable"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "receivable_payment" ADD CONSTRAINT "receivable_payment_tenant_id_company_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."company"("tenant_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "receivable_payment" ADD CONSTRAINT "receivable_payment_receivable_fk" FOREIGN KEY ("tenant_id","receivable_id") REFERENCES "public"."receivable"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "receivable_document_idx" ON "receivable" USING btree ("tenant_id","document_id");--> statement-breakpoint
CREATE INDEX "receivable_debt_idx" ON "receivable" USING btree ("tenant_id","customer_id") WHERE "receivable"."paid" < "receivable"."amount";--> statement-breakpoint
CREATE UNIQUE INDEX "receivable_instalment_position_idx" ON "receivable_instalment" USING btree ("tenant_id","receivable_id","position");--> statement-breakpoint
CREATE INDEX "receivable_payment_receivable_idx" ON "receivable_payment" USING btree ("tenant_id","receivable_id");--> statement-breakpoint
CREATE INDEX "sales_document_issued_idx" ON "sales_document" USING btree ("tenant_id","issued_at","id");--> statement-breakpoint
ALTER TABLE "sales_document" ADD CONSTRAINT "sales_document_payment_check" CHECK ("sales_document"."payment_condition" = 'cash' or ("sales_document"."payment_condition" = 'credit' and "sales_document"."customer_id" is not null));--> statement-breakpoint
SELECT erp_protect_table('receivable');
--> statement-breakpoint
SELECT erp_protect_ledger('receivable_instalment');
--> statement-breakpoint
SELECT erp_protect_ledger('receivable_payment');
--> statement-breakpoint
-- The same function as before, which now also freezes `payment_condition`.
CREATE OR REPLACE FUNCTION erp_freeze_sales_document() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.id, NEW.tenant_id, NEW.branch_id, NEW.type, NEW.series_id, NEW.series, NEW.number, NEW.issued_at,
      NEW.issue_date, NEW.sold_at, NEW.issued_by, NEW.issuer_ruc, NEW.issuer_name, NEW.issuer_address, NEW.issuer_ubigeo,
      NEW.establishment_code, NEW.customer_id, NEW.customer_doc_type, NEW.customer_doc_number, NEW.customer_name,
      NEW.customer_address, NEW.currency, NEW.exchange_rate, NEW.igv_percentage, NEW.taxed, NEW.exempt, NEW.unaffected,
      NEW.igv, NEW.total, NEW.moves_stock, NEW.payment_condition, NEW.created_at)
    IS DISTINCT FROM
     (OLD.id, OLD.tenant_id, OLD.branch_id, OLD.type, OLD.series_id, OLD.series, OLD.number, OLD.issued_at,
      OLD.issue_date, OLD.sold_at, OLD.issued_by, OLD.issuer_ruc, OLD.issuer_name, OLD.issuer_address, OLD.issuer_ubigeo,
      OLD.establishment_code, OLD.customer_id, OLD.customer_doc_type, OLD.customer_doc_number, OLD.customer_name,
      OLD.customer_address, OLD.currency, OLD.exchange_rate, OLD.igv_percentage, OLD.taxed, OLD.exempt, OLD.unaffected,
      OLD.igv, OLD.total, OLD.moves_stock, OLD.payment_condition, OLD.created_at)
  THEN
    RAISE EXCEPTION 'Document %-% cannot be edited: void it or issue a credit note', OLD.series, OLD.number
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
-- The documents issued before this were all cash sales. How each was paid was not kept.
INSERT INTO "receivable" ("id", "tenant_id", "branch_id", "document_id", "customer_id", "currency", "exchange_rate", "amount", "paid", "due_date")
SELECT gen_random_uuid(), "tenant_id", "branch_id", "id", "customer_id", "currency", "exchange_rate", "total", "total", "issue_date"
FROM "sales_document";
--> statement-breakpoint
INSERT INTO "receivable_payment" ("id", "tenant_id", "receivable_id", "method", "amount", "paid_at", "user_id")
SELECT gen_random_uuid(), r."tenant_id", r."id", 'other', r."amount", d."sold_at", d."issued_by"
FROM "receivable" r JOIN "sales_document" d ON d."tenant_id" = r."tenant_id" AND d."id" = r."document_id";
