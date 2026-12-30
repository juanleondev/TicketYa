CREATE TABLE "carrier" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"ruc" text NOT NULL,
	"name" text NOT NULL,
	"mtc_number" text,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp (3) with time zone,
	"deleted_by" text,
	CONSTRAINT "carrier_tenant_id_key" UNIQUE("tenant_id","id")
);
--> statement-breakpoint
CREATE TABLE "driver" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"id_type" text NOT NULL,
	"id_number" text NOT NULL,
	"first_names" text NOT NULL,
	"last_names" text NOT NULL,
	"licence" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp (3) with time zone,
	"deleted_by" text,
	CONSTRAINT "driver_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "driver_id_type_check" CHECK ("driver"."id_type" in ('dni', 'ce', 'passport'))
);
--> statement-breakpoint
CREATE TABLE "vehicle" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"plate" text NOT NULL,
	"description" text,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp (3) with time zone,
	"deleted_by" text,
	CONSTRAINT "vehicle_tenant_id_key" UNIQUE("tenant_id","id")
);
--> statement-breakpoint
ALTER TABLE "carrier" ADD CONSTRAINT "carrier_tenant_id_company_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."company"("tenant_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "driver" ADD CONSTRAINT "driver_tenant_id_company_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."company"("tenant_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vehicle" ADD CONSTRAINT "vehicle_tenant_id_company_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."company"("tenant_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "carrier_ruc_idx" ON "carrier" USING btree ("tenant_id","ruc") WHERE "carrier"."deleted_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "driver_id_number_idx" ON "driver" USING btree ("tenant_id","id_type","id_number") WHERE "driver"."deleted_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "vehicle_plate_idx" ON "vehicle" USING btree ("tenant_id","plate") WHERE "vehicle"."deleted_at" is null;--> statement-breakpoint
SELECT erp_protect_table('carrier');
--> statement-breakpoint
SELECT erp_protect_table('driver');
--> statement-breakpoint
SELECT erp_protect_table('vehicle');
