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
ALTER TABLE "register_sale" ADD COLUMN "warehouse_id" uuid;--> statement-breakpoint
ALTER TABLE "register_sale_link" ADD CONSTRAINT "register_sale_link_tenant_id_company_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."company"("tenant_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "register_sale_link" ADD CONSTRAINT "register_sale_link_product_fk" FOREIGN KEY ("tenant_id","product_id") REFERENCES "public"."product"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "register_sale_link_message_idx" ON "register_sale_link" USING btree ("tenant_id","message_id");--> statement-breakpoint
CREATE INDEX "register_sale_link_item_idx" ON "register_sale_link" USING btree ("tenant_id","sale_note_id","item_id","linked_at","message_id");--> statement-breakpoint
ALTER TABLE "register_sale" ADD CONSTRAINT "register_sale_warehouse_fk" FOREIGN KEY ("tenant_id","warehouse_id") REFERENCES "public"."warehouse"("tenant_id","id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
SELECT erp_protect_ledger('register_sale_link');
