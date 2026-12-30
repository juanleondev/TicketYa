CREATE TABLE "stock_adjustment" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"number" integer NOT NULL,
	"warehouse_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"reason" text NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_adjustment_tenant_id_key" UNIQUE("tenant_id","id")
);
--> statement-breakpoint
CREATE TABLE "stock_adjustment_line" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"adjustment_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"product_id" uuid NOT NULL,
	"product_name" text NOT NULL,
	"unit_name" text NOT NULL,
	"quantity" numeric(14, 4) NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_adjustment_line_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "stock_adjustment_line_quantity_check" CHECK ("stock_adjustment_line"."quantity" <> 0)
);
--> statement-breakpoint
CREATE TABLE "stock_count" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"number" integer NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"warehouse_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"family_id" uuid,
	"note" text,
	"started_at" timestamp (3) with time zone NOT NULL,
	"started_by" text NOT NULL,
	"applied_at" timestamp (3) with time zone,
	"applied_by" text,
	"cancelled_at" timestamp (3) with time zone,
	"cancelled_by" text,
	"cancel_reason" text,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_count_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "stock_count_status_check" CHECK ("stock_count"."status" in ('open', 'applied', 'cancelled')
        and ("stock_count"."status" = 'applied') = ("stock_count"."applied_at" is not null and "stock_count"."applied_by" is not null)
        and ("stock_count"."status" = 'cancelled') = ("stock_count"."cancelled_at" is not null and "stock_count"."cancelled_by" is not null and "stock_count"."cancel_reason" is not null))
);
--> statement-breakpoint
CREATE TABLE "stock_count_line" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"count_id" uuid NOT NULL,
	"warehouse_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"product_name" text NOT NULL,
	"unit_name" text NOT NULL,
	"counted_quantity" numeric(14, 4),
	"counted_at" timestamp (3) with time zone NOT NULL,
	"counted_by" text NOT NULL,
	"expected_quantity" numeric(14, 4),
	"open" boolean DEFAULT true NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_count_line_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "stock_count_line_quantity_check" CHECK ("stock_count_line"."counted_quantity" >= 0)
);
--> statement-breakpoint
ALTER TABLE "stock_adjustment" ADD CONSTRAINT "stock_adjustment_tenant_id_company_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."company"("tenant_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_adjustment" ADD CONSTRAINT "stock_adjustment_warehouse_fk" FOREIGN KEY ("tenant_id","warehouse_id") REFERENCES "public"."warehouse"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_adjustment" ADD CONSTRAINT "stock_adjustment_branch_fk" FOREIGN KEY ("tenant_id","branch_id") REFERENCES "public"."branch"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_adjustment_line" ADD CONSTRAINT "stock_adjustment_line_tenant_id_company_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."company"("tenant_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_adjustment_line" ADD CONSTRAINT "stock_adjustment_line_adjustment_fk" FOREIGN KEY ("tenant_id","adjustment_id") REFERENCES "public"."stock_adjustment"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_adjustment_line" ADD CONSTRAINT "stock_adjustment_line_product_fk" FOREIGN KEY ("tenant_id","product_id") REFERENCES "public"."product"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_count" ADD CONSTRAINT "stock_count_tenant_id_company_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."company"("tenant_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_count" ADD CONSTRAINT "stock_count_warehouse_fk" FOREIGN KEY ("tenant_id","warehouse_id") REFERENCES "public"."warehouse"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_count" ADD CONSTRAINT "stock_count_branch_fk" FOREIGN KEY ("tenant_id","branch_id") REFERENCES "public"."branch"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_count" ADD CONSTRAINT "stock_count_family_fk" FOREIGN KEY ("tenant_id","family_id") REFERENCES "public"."product_family"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_count_line" ADD CONSTRAINT "stock_count_line_tenant_id_company_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."company"("tenant_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_count_line" ADD CONSTRAINT "stock_count_line_count_fk" FOREIGN KEY ("tenant_id","count_id") REFERENCES "public"."stock_count"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_count_line" ADD CONSTRAINT "stock_count_line_warehouse_fk" FOREIGN KEY ("tenant_id","warehouse_id") REFERENCES "public"."warehouse"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_count_line" ADD CONSTRAINT "stock_count_line_product_fk" FOREIGN KEY ("tenant_id","product_id") REFERENCES "public"."product"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "stock_adjustment_number_idx" ON "stock_adjustment" USING btree ("tenant_id","number");--> statement-breakpoint
CREATE INDEX "stock_adjustment_branch_idx" ON "stock_adjustment" USING btree ("tenant_id","branch_id","number");--> statement-breakpoint
CREATE UNIQUE INDEX "stock_adjustment_line_product_idx" ON "stock_adjustment_line" USING btree ("tenant_id","adjustment_id","product_id");--> statement-breakpoint
CREATE UNIQUE INDEX "stock_count_number_idx" ON "stock_count" USING btree ("tenant_id","number");--> statement-breakpoint
CREATE INDEX "stock_count_branch_idx" ON "stock_count" USING btree ("tenant_id","branch_id","number");--> statement-breakpoint
CREATE UNIQUE INDEX "stock_count_line_product_idx" ON "stock_count_line" USING btree ("tenant_id","count_id","product_id");--> statement-breakpoint
CREATE UNIQUE INDEX "stock_count_line_open_idx" ON "stock_count_line" USING btree ("tenant_id","warehouse_id","product_id") WHERE "stock_count_line"."open" and "stock_count_line"."counted_quantity" is not null;--> statement-breakpoint
CREATE INDEX "stock_count_line_applied_idx" ON "stock_count_line" USING btree ("tenant_id","product_id","counted_at") WHERE "stock_count_line"."expected_quantity" is not null;--> statement-breakpoint
SELECT erp_protect_ledger('stock_adjustment');
--> statement-breakpoint
SELECT erp_protect_ledger('stock_adjustment_line');
--> statement-breakpoint
SELECT erp_protect_table('stock_count');
--> statement-breakpoint
SELECT erp_protect_table('stock_count_line');
