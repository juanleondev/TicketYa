CREATE TABLE "payable" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"branch_id" uuid NOT NULL,
	"supplier_id" uuid NOT NULL,
	"purchase_id" uuid NOT NULL,
	"currency" text NOT NULL,
	"due_date" date NOT NULL,
	"amount" numeric(14, 2) NOT NULL,
	"balance" numeric(14, 2) NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp (3) with time zone,
	"deleted_by" text,
	CONSTRAINT "payable_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "payable_currency_check" CHECK ("payable"."currency" in ('PEN', 'USD')),
	CONSTRAINT "payable_amount_check" CHECK ("payable"."amount" >= 0)
);
--> statement-breakpoint
CREATE TABLE "payable_movement" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"payable_id" uuid NOT NULL,
	"reason" text NOT NULL,
	"source_id" uuid NOT NULL,
	"amount" numeric(14, 2) NOT NULL,
	"balance" numeric(14, 2) NOT NULL,
	"reverses_id" uuid,
	"user_id" text,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payable_movement_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "payable_movement_reason_check" CHECK ("payable_movement"."reason" in ('purchase', 'supplier_credit_note'))
);
--> statement-breakpoint
CREATE TABLE "purchase" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"branch_id" uuid NOT NULL,
	"warehouse_id" uuid NOT NULL,
	"supplier_id" uuid,
	"status" text NOT NULL,
	"document_type" text NOT NULL,
	"series" text,
	"number" text,
	"issue_date" date,
	"received_date" date,
	"payment_term_days" integer DEFAULT 0 NOT NULL,
	"currency" text NOT NULL,
	"exchange_rate" numeric(6, 3),
	"discount" numeric(14, 2) DEFAULT '0.00' NOT NULL,
	"igv_rate" numeric(4, 2),
	"base" numeric(14, 2),
	"taxable_base" numeric(14, 2),
	"igv" numeric(14, 2),
	"total" numeric(14, 2),
	"created_by" text NOT NULL,
	"registered_at" timestamp (3) with time zone,
	"registered_by" text,
	"voided_at" timestamp (3) with time zone,
	"voided_by" text,
	"void_reason" text,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp (3) with time zone,
	"deleted_by" text,
	CONSTRAINT "purchase_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "purchase_status_check" CHECK (case "purchase"."status" when 'draft' then "purchase"."registered_at" is null
        else "purchase"."status" in ('registered', 'void') and "purchase"."deleted_at" is null
          and num_nulls("purchase"."supplier_id", "purchase"."number", "purchase"."issue_date", "purchase"."received_date", "purchase"."igv_rate", "purchase"."base",
            "purchase"."taxable_base", "purchase"."igv", "purchase"."total", "purchase"."registered_at", "purchase"."registered_by") = 0
          and ("purchase"."currency" = 'USD') = ("purchase"."exchange_rate" is not null) end),
	CONSTRAINT "purchase_void_check" CHECK (num_nulls("purchase"."voided_at", "purchase"."voided_by", "purchase"."void_reason") = case "purchase"."status" when 'void' then 0 else 3 end),
	CONSTRAINT "purchase_document_type_check" CHECK ("purchase"."document_type" in ('factura', 'boleta', 'other')),
	CONSTRAINT "purchase_currency_check" CHECK ("purchase"."currency" in ('PEN', 'USD') and "purchase"."exchange_rate" > 0),
	CONSTRAINT "purchase_term_check" CHECK ("purchase"."payment_term_days" >= 0),
	CONSTRAINT "purchase_amounts_check" CHECK ("purchase"."discount" >= 0 and "purchase"."taxable_base" between 0 and "purchase"."base" and "purchase"."igv" >= 0 and "purchase"."total" = "purchase"."base" + "purchase"."igv")
);
--> statement-breakpoint
CREATE TABLE "purchase_line" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"purchase_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"product_id" uuid NOT NULL,
	"product_name" text NOT NULL,
	"unit_name" text NOT NULL,
	"igv_type" text,
	"quantity" numeric(14, 4) NOT NULL,
	"unit_cost" numeric(18, 7),
	"net_cost_pen" numeric(18, 7),
	"net_cost_usd" numeric(18, 7),
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp (3) with time zone,
	"deleted_by" text,
	CONSTRAINT "purchase_line_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "purchase_line_igv_type_check" CHECK ("purchase_line"."igv_type" in ('taxed', 'exempt', 'unaffected')),
	CONSTRAINT "purchase_line_quantity_check" CHECK ("purchase_line"."position" > 0 and "purchase_line"."quantity" > 0),
	CONSTRAINT "purchase_line_cost_check" CHECK ("purchase_line"."unit_cost" >= 0 and "purchase_line"."net_cost_pen" >= 0 and "purchase_line"."net_cost_usd" >= 0)
);
--> statement-breakpoint
ALTER TABLE "payable" ADD CONSTRAINT "payable_tenant_id_company_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."company"("tenant_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payable" ADD CONSTRAINT "payable_branch_fk" FOREIGN KEY ("tenant_id","branch_id") REFERENCES "public"."branch"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payable" ADD CONSTRAINT "payable_supplier_fk" FOREIGN KEY ("tenant_id","supplier_id") REFERENCES "public"."party"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payable" ADD CONSTRAINT "payable_purchase_fk" FOREIGN KEY ("tenant_id","purchase_id") REFERENCES "public"."purchase"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payable_movement" ADD CONSTRAINT "payable_movement_tenant_id_company_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."company"("tenant_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payable_movement" ADD CONSTRAINT "payable_movement_payable_fk" FOREIGN KEY ("tenant_id","payable_id") REFERENCES "public"."payable"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payable_movement" ADD CONSTRAINT "payable_movement_reverses_fk" FOREIGN KEY ("tenant_id","reverses_id") REFERENCES "public"."payable_movement"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase" ADD CONSTRAINT "purchase_tenant_id_company_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."company"("tenant_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase" ADD CONSTRAINT "purchase_branch_fk" FOREIGN KEY ("tenant_id","branch_id") REFERENCES "public"."branch"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase" ADD CONSTRAINT "purchase_warehouse_fk" FOREIGN KEY ("tenant_id","warehouse_id") REFERENCES "public"."warehouse"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase" ADD CONSTRAINT "purchase_supplier_fk" FOREIGN KEY ("tenant_id","supplier_id") REFERENCES "public"."party"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_line" ADD CONSTRAINT "purchase_line_tenant_id_company_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."company"("tenant_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_line" ADD CONSTRAINT "purchase_line_purchase_fk" FOREIGN KEY ("tenant_id","purchase_id") REFERENCES "public"."purchase"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_line" ADD CONSTRAINT "purchase_line_product_fk" FOREIGN KEY ("tenant_id","product_id") REFERENCES "public"."product"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "payable_purchase_idx" ON "payable" USING btree ("tenant_id","purchase_id") WHERE "payable"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX "payable_due_idx" ON "payable" USING btree ("tenant_id","due_date","id");--> statement-breakpoint
CREATE INDEX "payable_movement_payable_idx" ON "payable_movement" USING btree ("tenant_id","payable_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "payable_movement_source_idx" ON "payable_movement" USING btree ("tenant_id","reason","source_id") WHERE "payable_movement"."reverses_id" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "payable_movement_reverses_idx" ON "payable_movement" USING btree ("tenant_id","reverses_id");--> statement-breakpoint
CREATE UNIQUE INDEX "purchase_document_idx" ON "purchase" USING btree ("tenant_id","supplier_id","document_type",coalesce("series", ''),"number") WHERE "purchase"."deleted_at" is null and "purchase"."status" <> 'void';--> statement-breakpoint
CREATE INDEX "purchase_date_idx" ON "purchase" USING btree ("tenant_id","issue_date","id");--> statement-breakpoint
CREATE UNIQUE INDEX "purchase_line_position_idx" ON "purchase_line" USING btree ("tenant_id","purchase_id","position") WHERE "purchase_line"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX "purchase_line_product_idx" ON "purchase_line" USING btree ("tenant_id","product_id");--> statement-breakpoint
SELECT erp_protect_table('purchase');
--> statement-breakpoint
SELECT erp_protect_table('purchase_line');
--> statement-breakpoint
SELECT erp_protect_table('payable');
--> statement-breakpoint
SELECT erp_protect_ledger('payable_movement');
