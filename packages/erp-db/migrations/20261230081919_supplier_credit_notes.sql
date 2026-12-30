CREATE TABLE "supplier_credit_note" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"purchase_id" uuid NOT NULL,
	"supplier_id" uuid NOT NULL,
	"series" text,
	"number" text NOT NULL,
	"issue_date" date NOT NULL,
	"returned_date" date NOT NULL,
	"base" numeric(14, 2) NOT NULL,
	"taxable_base" numeric(14, 2) NOT NULL,
	"igv" numeric(14, 2) NOT NULL,
	"total" numeric(14, 2) NOT NULL,
	"created_by" text NOT NULL,
	"voided_at" timestamp (3) with time zone,
	"voided_by" text,
	"void_reason" text,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp (3) with time zone,
	"deleted_by" text,
	CONSTRAINT "supplier_credit_note_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "supplier_credit_note_void_check" CHECK (num_nulls("supplier_credit_note"."voided_at", "supplier_credit_note"."voided_by", "supplier_credit_note"."void_reason") in (0, 3)),
	CONSTRAINT "supplier_credit_note_amounts_check" CHECK ("supplier_credit_note"."taxable_base" between 0 and "supplier_credit_note"."base" and "supplier_credit_note"."igv" >= 0 and "supplier_credit_note"."total" = "supplier_credit_note"."base" + "supplier_credit_note"."igv")
);
--> statement-breakpoint
CREATE TABLE "supplier_credit_note_line" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"credit_note_id" uuid NOT NULL,
	"purchase_line_id" uuid NOT NULL,
	"quantity" numeric(14, 4) NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "supplier_credit_note_line_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "supplier_credit_note_line_quantity_check" CHECK ("supplier_credit_note_line"."quantity" > 0)
);
--> statement-breakpoint
ALTER TABLE "supplier_credit_note" ADD CONSTRAINT "supplier_credit_note_tenant_id_company_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."company"("tenant_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_credit_note" ADD CONSTRAINT "supplier_credit_note_purchase_fk" FOREIGN KEY ("tenant_id","purchase_id") REFERENCES "public"."purchase"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_credit_note" ADD CONSTRAINT "supplier_credit_note_supplier_fk" FOREIGN KEY ("tenant_id","supplier_id") REFERENCES "public"."party"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_credit_note_line" ADD CONSTRAINT "supplier_credit_note_line_tenant_id_company_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."company"("tenant_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_credit_note_line" ADD CONSTRAINT "supplier_credit_note_line_note_fk" FOREIGN KEY ("tenant_id","credit_note_id") REFERENCES "public"."supplier_credit_note"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_credit_note_line" ADD CONSTRAINT "supplier_credit_note_line_purchase_fk" FOREIGN KEY ("tenant_id","purchase_line_id") REFERENCES "public"."purchase_line"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "supplier_credit_note_document_idx" ON "supplier_credit_note" USING btree ("tenant_id","supplier_id",coalesce("series", ''),"number") WHERE "supplier_credit_note"."deleted_at" is null and "supplier_credit_note"."voided_at" is null;--> statement-breakpoint
CREATE INDEX "supplier_credit_note_purchase_idx" ON "supplier_credit_note" USING btree ("tenant_id","purchase_id");--> statement-breakpoint
CREATE UNIQUE INDEX "supplier_credit_note_line_note_idx" ON "supplier_credit_note_line" USING btree ("tenant_id","credit_note_id","purchase_line_id");--> statement-breakpoint
CREATE INDEX "supplier_credit_note_line_purchase_idx" ON "supplier_credit_note_line" USING btree ("tenant_id","purchase_line_id");--> statement-breakpoint
SELECT erp_protect_table('supplier_credit_note');
--> statement-breakpoint
SELECT erp_protect_ledger('supplier_credit_note_line');
