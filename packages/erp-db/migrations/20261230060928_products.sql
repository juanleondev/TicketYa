CREATE TABLE "product" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"code" integer NOT NULL,
	"sku" text,
	"previous_code" text,
	"barcode" text,
	"name" text NOT NULL,
	"family_id" uuid,
	"group_id" uuid,
	"brand_id" uuid,
	"unit_id" uuid NOT NULL,
	"igv_type" text DEFAULT 'taxed' NOT NULL,
	"list_price" numeric(14, 2),
	"min_price" numeric(14, 2),
	"supplier_id" uuid,
	"sunat_code" text,
	"active" boolean DEFAULT true NOT NULL,
	"last_cost_pen" numeric(18, 7),
	"last_cost_usd" numeric(18, 7),
	"search_text" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp (3) with time zone,
	"deleted_by" text,
	CONSTRAINT "product_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "product_code_check" CHECK ("product"."code" > 0),
	CONSTRAINT "product_group_check" CHECK ("product"."group_id" is null or "product"."family_id" is not null),
	CONSTRAINT "product_igv_type_check" CHECK ("product"."igv_type" in ('taxed', 'exempt', 'unaffected')),
	CONSTRAINT "product_price_check" CHECK ("product"."list_price" > 0 and "product"."min_price" > 0 and "product"."min_price" <= "product"."list_price"),
	CONSTRAINT "product_sunat_code_check" CHECK ("product"."sunat_code" ~ '^[0-9]{8}$'),
	CONSTRAINT "product_cost_check" CHECK ("product"."last_cost_pen" >= 0 and "product"."last_cost_usd" >= 0)
);
--> statement-breakpoint
ALTER TABLE "product" ADD CONSTRAINT "product_tenant_id_company_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."company"("tenant_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product" ADD CONSTRAINT "product_family_fk" FOREIGN KEY ("tenant_id","family_id") REFERENCES "public"."product_family"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product" ADD CONSTRAINT "product_group_fk" FOREIGN KEY ("tenant_id","group_id") REFERENCES "public"."product_group"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product" ADD CONSTRAINT "product_brand_fk" FOREIGN KEY ("tenant_id","brand_id") REFERENCES "public"."brand"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product" ADD CONSTRAINT "product_unit_fk" FOREIGN KEY ("tenant_id","unit_id") REFERENCES "public"."unit"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product" ADD CONSTRAINT "product_supplier_fk" FOREIGN KEY ("tenant_id","supplier_id") REFERENCES "public"."party"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "product_code_idx" ON "product" USING btree ("tenant_id","code");--> statement-breakpoint
CREATE UNIQUE INDEX "product_sku_idx" ON "product" USING btree ("tenant_id",lower("sku")) WHERE "product"."active" and "product"."deleted_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "product_barcode_idx" ON "product" USING btree ("tenant_id",lower("barcode")) WHERE "product"."active" and "product"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX "product_name_idx" ON "product" USING btree ("tenant_id","name" collate "es-x-icu","id");--> statement-breakpoint
SELECT erp_protect_table('product');
