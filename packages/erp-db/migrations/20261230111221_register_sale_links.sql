CREATE TABLE "register_sale_link" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"message_id" uuid NOT NULL,
	"sale_note_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"source" text NOT NULL,
	"product_id" uuid,
	"linked_at" timestamp (3) with time zone NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "register_sale_link_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "register_sale_link_source_check" CHECK ("register_sale_link"."source" = 'erp' or ("register_sale_link"."source" in ('none', 'other') and "register_sale_link"."product_id" is null))
);
--> statement-breakpoint
ALTER TABLE "register_sale" DROP CONSTRAINT "register_sale_status_check";--> statement-breakpoint
ALTER TABLE "register_sale" DROP CONSTRAINT "register_sale_void_check";--> statement-breakpoint
ALTER TABLE "register_sale" DROP CONSTRAINT "register_sale_branch_check";--> statement-breakpoint
ALTER TABLE "register_sale" ADD COLUMN "warehouse_id" uuid;--> statement-breakpoint
ALTER TABLE "register_sale" ADD COLUMN "document_id" uuid;--> statement-breakpoint
ALTER TABLE "register_sale" ADD COLUMN "document_problem" text;--> statement-breakpoint
ALTER TABLE "register_sale" ADD COLUMN "document_problem_detail" text;--> statement-breakpoint
ALTER TABLE "register_sale" ADD COLUMN "document_tried_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "register_sale_link" ADD CONSTRAINT "register_sale_link_tenant_id_company_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."company"("tenant_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "register_sale_link" ADD CONSTRAINT "register_sale_link_product_fk" FOREIGN KEY ("tenant_id","product_id") REFERENCES "public"."product"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "register_sale_link_message_idx" ON "register_sale_link" USING btree ("tenant_id","message_id");--> statement-breakpoint
CREATE INDEX "register_sale_link_item_idx" ON "register_sale_link" USING btree ("tenant_id","sale_note_id","item_id","linked_at","message_id");--> statement-breakpoint
ALTER TABLE "register_sale" ADD CONSTRAINT "register_sale_warehouse_fk" FOREIGN KEY ("tenant_id","warehouse_id") REFERENCES "public"."warehouse"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "register_sale" ADD CONSTRAINT "register_sale_document_fk" FOREIGN KEY ("tenant_id","document_id") REFERENCES "public"."sales_document"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "register_sale_sold_idx" ON "register_sale" USING btree ("tenant_id","sold_at","id");--> statement-breakpoint
CREATE INDEX "register_sale_number_idx" ON "register_sale" USING btree ("tenant_id","series","number");--> statement-breakpoint
CREATE UNIQUE INDEX "register_sale_document_idx" ON "register_sale" USING btree ("tenant_id","document_id");--> statement-breakpoint
CREATE INDEX "register_sale_pending_idx" ON "register_sale" USING btree ("tenant_id","document_tried_at") WHERE "register_sale"."status" = 'to_invoice' and "register_sale"."requested_document" is not null;--> statement-breakpoint
ALTER TABLE "register_sale" ADD CONSTRAINT "register_sale_invoiced_check" CHECK (case when "register_sale"."status" in ('invoiced', 'void_pending') then "register_sale"."document_id" is not null else "register_sale"."document_id" is null or "register_sale"."status" = 'voided' end);--> statement-breakpoint
ALTER TABLE "register_sale" ADD CONSTRAINT "register_sale_problem_check" CHECK (("register_sale"."document_problem" is null) = ("register_sale"."document_problem_detail" is null)
        and ("register_sale"."document_problem" is null or ("register_sale"."status" = 'to_invoice' and "register_sale"."document_problem" in ('customer', 'amounts', 'other'))));--> statement-breakpoint
ALTER TABLE "register_sale" ADD CONSTRAINT "register_sale_status_check" CHECK ("register_sale"."status" in ('awaiting_sale', 'waiting', 'to_invoice', 'invoiced', 'void_pending', 'voided'));--> statement-breakpoint
ALTER TABLE "register_sale" ADD CONSTRAINT "register_sale_void_check" CHECK (num_nulls("register_sale"."voided_at", "register_sale"."void_reason") = case when "register_sale"."status" in ('awaiting_sale', 'void_pending', 'voided') then 0 else 2 end);--> statement-breakpoint
ALTER TABLE "register_sale" ADD CONSTRAINT "register_sale_branch_check" CHECK ("register_sale"."status" not in ('to_invoice', 'invoiced', 'void_pending') or "register_sale"."branch_id" is not null);
--> statement-breakpoint
SELECT erp_protect_ledger('register_sale_link');
