CREATE TABLE "brand" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"name" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp (3) with time zone,
	"deleted_by" text,
	CONSTRAINT "brand_tenant_id_key" UNIQUE("tenant_id","id")
);
--> statement-breakpoint
CREATE TABLE "product_family" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"name" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp (3) with time zone,
	"deleted_by" text,
	CONSTRAINT "product_family_tenant_id_key" UNIQUE("tenant_id","id")
);
--> statement-breakpoint
CREATE TABLE "product_group" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"family_id" uuid NOT NULL,
	"name" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp (3) with time zone,
	"deleted_by" text,
	CONSTRAINT "product_group_tenant_id_key" UNIQUE("tenant_id","id")
);
--> statement-breakpoint
CREATE TABLE "unit" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"name" text NOT NULL,
	"sunat_code" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp (3) with time zone,
	"deleted_by" text,
	CONSTRAINT "unit_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "unit_sunat_code_check" CHECK ("unit"."sunat_code" ~ '^[A-Z0-9]{2,3}$')
);
--> statement-breakpoint
ALTER TABLE "brand" ADD CONSTRAINT "brand_tenant_id_company_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."company"("tenant_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_family" ADD CONSTRAINT "product_family_tenant_id_company_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."company"("tenant_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_group" ADD CONSTRAINT "product_group_tenant_id_company_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."company"("tenant_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_group" ADD CONSTRAINT "product_group_family_fk" FOREIGN KEY ("tenant_id","family_id") REFERENCES "public"."product_family"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "unit" ADD CONSTRAINT "unit_tenant_id_company_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."company"("tenant_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "brand_name_idx" ON "brand" USING btree ("tenant_id",lower("name")) WHERE "brand"."deleted_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "product_family_name_idx" ON "product_family" USING btree ("tenant_id",lower("name")) WHERE "product_family"."deleted_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "product_group_name_idx" ON "product_group" USING btree ("tenant_id","family_id",lower("name")) WHERE "product_group"."deleted_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "unit_name_idx" ON "unit" USING btree ("tenant_id",lower("name")) WHERE "unit"."deleted_at" is null;--> statement-breakpoint
SELECT erp_protect_table('product_family');
--> statement-breakpoint
SELECT erp_protect_table('product_group');
--> statement-breakpoint
SELECT erp_protect_table('brand');
--> statement-breakpoint
SELECT erp_protect_table('unit');
