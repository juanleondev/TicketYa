CREATE TABLE "branch" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"name" text NOT NULL,
	"address" text,
	"ubigeo" text,
	"phone" text,
	"establishment_code" text NOT NULL,
	"store_id" text,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp (3) with time zone,
	"deleted_by" text,
	CONSTRAINT "branch_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "branch_ubigeo_check" CHECK ("branch"."ubigeo" ~ '^[0-9]{6}$'),
	CONSTRAINT "branch_establishment_check" CHECK ("branch"."establishment_code" ~ '^[0-9]{4}$')
);
--> statement-breakpoint
CREATE TABLE "warehouse" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"branch_id" uuid NOT NULL,
	"name" text NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp (3) with time zone,
	"deleted_by" text,
	CONSTRAINT "warehouse_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "warehouse_default_check" CHECK ("warehouse"."active" or not "warehouse"."is_default")
);
--> statement-breakpoint
CREATE TABLE "company_logo" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"content_type" text NOT NULL,
	"data" "bytea" NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp (3) with time zone,
	"deleted_by" text,
	CONSTRAINT "company_logo_size_check" CHECK (octet_length("company_logo"."data") <= 262144)
);
--> statement-breakpoint
CREATE TABLE "igv_rate" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"valid_from" date NOT NULL,
	"percentage" numeric(4, 2) NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp (3) with time zone,
	"deleted_by" text,
	CONSTRAINT "igv_rate_percentage_check" CHECK ("igv_rate"."percentage" >= 0)
);
--> statement-breakpoint
ALTER TABLE "company" ADD COLUMN "address" text;--> statement-breakpoint
ALTER TABLE "company" ADD COLUMN "ubigeo" text;--> statement-breakpoint
ALTER TABLE "branch" ADD CONSTRAINT "branch_tenant_id_company_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."company"("tenant_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "warehouse" ADD CONSTRAINT "warehouse_tenant_id_company_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."company"("tenant_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "warehouse" ADD CONSTRAINT "warehouse_branch_fk" FOREIGN KEY ("tenant_id","branch_id") REFERENCES "public"."branch"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "company_logo" ADD CONSTRAINT "company_logo_tenant_id_company_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."company"("tenant_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "igv_rate" ADD CONSTRAINT "igv_rate_tenant_id_company_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."company"("tenant_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "branch_name_idx" ON "branch" USING btree ("tenant_id",lower("name")) WHERE "branch"."deleted_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "branch_establishment_idx" ON "branch" USING btree ("tenant_id","establishment_code") WHERE "branch"."deleted_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "branch_store_idx" ON "branch" USING btree ("tenant_id","store_id") WHERE "branch"."deleted_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "warehouse_name_idx" ON "warehouse" USING btree ("tenant_id","branch_id",lower("name")) WHERE "warehouse"."deleted_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "warehouse_default_idx" ON "warehouse" USING btree ("tenant_id","branch_id") WHERE "warehouse"."is_default" and "warehouse"."deleted_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "company_logo_current_idx" ON "company_logo" USING btree ("tenant_id") WHERE "company_logo"."deleted_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "igv_rate_valid_from_idx" ON "igv_rate" USING btree ("tenant_id","valid_from") WHERE "igv_rate"."deleted_at" is null;--> statement-breakpoint
ALTER TABLE "company" ADD CONSTRAINT "company_ubigeo_check" CHECK ("company"."ubigeo" ~ '^[0-9]{6}$');--> statement-breakpoint
SELECT erp_protect_table('branch');
--> statement-breakpoint
SELECT erp_protect_table('warehouse');
--> statement-breakpoint
SELECT erp_protect_table('company_logo');
--> statement-breakpoint
SELECT erp_protect_table('igv_rate');
