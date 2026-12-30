CREATE TABLE "register_sale" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"sale_note_id" uuid NOT NULL,
	"series" text NOT NULL,
	"number" integer NOT NULL,
	"store_id" text NOT NULL,
	"store_name" text NOT NULL,
	"branch_id" uuid,
	"status" text NOT NULL,
	"waiting_reason" text,
	"sold_at" timestamp (3) with time zone,
	"total" numeric(14, 2),
	"discount" numeric(14, 2),
	"prices_include_igv" boolean,
	"requested_document" text,
	"voided_at" timestamp (3) with time zone,
	"void_reason" text,
	"voided_by" text,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "register_sale_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "register_sale_status_check" CHECK ("register_sale"."status" in ('awaiting_sale', 'waiting', 'to_invoice', 'voided')),
	CONSTRAINT "register_sale_waiting_check" CHECK (("register_sale"."status" = 'waiting') = ("register_sale"."waiting_reason" is not null) and ("register_sale"."waiting_reason" is null or "register_sale"."waiting_reason" = 'no_branch')),
	CONSTRAINT "register_sale_arrived_check" CHECK (num_nulls("register_sale"."sold_at", "register_sale"."total", "register_sale"."discount", "register_sale"."prices_include_igv") = case "register_sale"."status" when 'awaiting_sale' then 4 else 0 end),
	CONSTRAINT "register_sale_void_check" CHECK (num_nulls("register_sale"."voided_at", "register_sale"."void_reason") = case when "register_sale"."status" in ('awaiting_sale', 'voided') then 0 else 2 end),
	CONSTRAINT "register_sale_branch_check" CHECK ("register_sale"."status" <> 'to_invoice' or "register_sale"."branch_id" is not null),
	CONSTRAINT "register_sale_document_check" CHECK ("register_sale"."requested_document" is null or "register_sale"."requested_document" in ('boleta', 'factura'))
);
--> statement-breakpoint
CREATE TABLE "register_sale_item" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"register_sale_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"product_id" uuid,
	"problem" text,
	"description" text NOT NULL,
	"quantity" numeric(14, 4) NOT NULL,
	"unit_price" numeric(18, 7) NOT NULL,
	"discount" numeric(14, 2) NOT NULL,
	"total" numeric(14, 2) NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "register_sale_item_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "register_sale_item_problem_check" CHECK (("register_sale_item"."product_id" is null) = ("register_sale_item"."problem" is not null)
        and ("register_sale_item"."problem" is null or "register_sale_item"."problem" in ('free_text', 'other_catalog', 'unknown_product'))),
	CONSTRAINT "register_sale_item_amount_check" CHECK ("register_sale_item"."position" > 0 and "register_sale_item"."quantity" > 0 and least("register_sale_item"."unit_price", "register_sale_item"."discount", "register_sale_item"."total") >= 0)
);
--> statement-breakpoint
CREATE TABLE "ticketya_message" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"message_id" uuid NOT NULL,
	"type" text NOT NULL,
	"version" integer NOT NULL,
	"sale_note_id" uuid NOT NULL,
	"occurred_at" timestamp (3) with time zone NOT NULL,
	"data" jsonb NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "register_sale" ADD CONSTRAINT "register_sale_tenant_id_company_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."company"("tenant_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "register_sale" ADD CONSTRAINT "register_sale_branch_fk" FOREIGN KEY ("tenant_id","branch_id") REFERENCES "public"."branch"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "register_sale_item" ADD CONSTRAINT "register_sale_item_tenant_id_company_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."company"("tenant_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "register_sale_item" ADD CONSTRAINT "register_sale_item_sale_fk" FOREIGN KEY ("tenant_id","register_sale_id") REFERENCES "public"."register_sale"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "register_sale_item" ADD CONSTRAINT "register_sale_item_product_fk" FOREIGN KEY ("tenant_id","product_id") REFERENCES "public"."product"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticketya_message" ADD CONSTRAINT "ticketya_message_tenant_id_company_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."company"("tenant_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "register_sale_note_idx" ON "register_sale" USING btree ("tenant_id","sale_note_id");--> statement-breakpoint
CREATE INDEX "register_sale_status_idx" ON "register_sale" USING btree ("tenant_id","status","sold_at");--> statement-breakpoint
CREATE INDEX "register_sale_waiting_idx" ON "register_sale" USING btree ("tenant_id","store_id") WHERE "register_sale"."status" = 'waiting';--> statement-breakpoint
CREATE UNIQUE INDEX "register_sale_item_item_idx" ON "register_sale_item" USING btree ("tenant_id","register_sale_id","item_id");--> statement-breakpoint
CREATE UNIQUE INDEX "register_sale_item_position_idx" ON "register_sale_item" USING btree ("tenant_id","register_sale_id","position");--> statement-breakpoint
CREATE INDEX "register_sale_item_problem_idx" ON "register_sale_item" USING btree ("tenant_id","register_sale_id") WHERE "register_sale_item"."problem" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "ticketya_message_message_idx" ON "ticketya_message" USING btree ("tenant_id","message_id");--> statement-breakpoint
CREATE INDEX "ticketya_message_sale_idx" ON "ticketya_message" USING btree ("tenant_id","sale_note_id","type");--> statement-breakpoint
SELECT erp_protect_ledger('ticketya_message');
--> statement-breakpoint
SELECT erp_protect_table('register_sale');
--> statement-breakpoint
SELECT erp_protect_ledger('register_sale_item');
