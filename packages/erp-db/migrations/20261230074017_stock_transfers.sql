CREATE TABLE "stock_transfer" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"number" integer NOT NULL,
	"status" text DEFAULT 'sent' NOT NULL,
	"from_warehouse_id" uuid NOT NULL,
	"to_warehouse_id" uuid NOT NULL,
	"from_branch_id" uuid NOT NULL,
	"to_branch_id" uuid NOT NULL,
	"note" text,
	"sent_at" timestamp (3) with time zone NOT NULL,
	"sent_by" text NOT NULL,
	"received_at" timestamp (3) with time zone,
	"received_by" text,
	"received_note" text,
	"has_differences" boolean DEFAULT false NOT NULL,
	"cancelled_at" timestamp (3) with time zone,
	"cancelled_by" text,
	"cancel_reason" text,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_transfer_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "stock_transfer_warehouses_check" CHECK ("stock_transfer"."from_warehouse_id" <> "stock_transfer"."to_warehouse_id"),
	CONSTRAINT "stock_transfer_status_check" CHECK (("stock_transfer"."status" = 'received') = ("stock_transfer"."received_at" is not null and "stock_transfer"."received_by" is not null)
        and ("stock_transfer"."status" = 'cancelled') = ("stock_transfer"."cancelled_at" is not null and "stock_transfer"."cancelled_by" is not null and "stock_transfer"."cancel_reason" is not null)
        and "stock_transfer"."status" in ('sent', 'received', 'cancelled')),
	CONSTRAINT "stock_transfer_differences_check" CHECK (not "stock_transfer"."has_differences" or ("stock_transfer"."status" = 'received' and "stock_transfer"."received_note" is not null))
);
--> statement-breakpoint
CREATE TABLE "stock_transfer_line" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"transfer_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"product_id" uuid NOT NULL,
	"product_name" text NOT NULL,
	"unit_name" text NOT NULL,
	"quantity" numeric(14, 4) NOT NULL,
	"received_quantity" numeric(14, 4),
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_transfer_line_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "stock_transfer_line_quantity_check" CHECK ("stock_transfer_line"."quantity" > 0 and "stock_transfer_line"."received_quantity" >= 0)
);
--> statement-breakpoint
ALTER TABLE "stock_transfer" ADD CONSTRAINT "stock_transfer_tenant_id_company_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."company"("tenant_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_transfer" ADD CONSTRAINT "stock_transfer_from_fk" FOREIGN KEY ("tenant_id","from_warehouse_id") REFERENCES "public"."warehouse"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_transfer" ADD CONSTRAINT "stock_transfer_to_fk" FOREIGN KEY ("tenant_id","to_warehouse_id") REFERENCES "public"."warehouse"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_transfer" ADD CONSTRAINT "stock_transfer_from_branch_fk" FOREIGN KEY ("tenant_id","from_branch_id") REFERENCES "public"."branch"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_transfer" ADD CONSTRAINT "stock_transfer_to_branch_fk" FOREIGN KEY ("tenant_id","to_branch_id") REFERENCES "public"."branch"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_transfer_line" ADD CONSTRAINT "stock_transfer_line_tenant_id_company_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."company"("tenant_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_transfer_line" ADD CONSTRAINT "stock_transfer_line_transfer_fk" FOREIGN KEY ("tenant_id","transfer_id") REFERENCES "public"."stock_transfer"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_transfer_line" ADD CONSTRAINT "stock_transfer_line_product_fk" FOREIGN KEY ("tenant_id","product_id") REFERENCES "public"."product"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "stock_transfer_number_idx" ON "stock_transfer" USING btree ("tenant_id","number");--> statement-breakpoint
CREATE INDEX "stock_transfer_from_idx" ON "stock_transfer" USING btree ("tenant_id","from_branch_id","number");--> statement-breakpoint
CREATE INDEX "stock_transfer_to_idx" ON "stock_transfer" USING btree ("tenant_id","to_branch_id","number");--> statement-breakpoint
CREATE UNIQUE INDEX "stock_transfer_line_position_idx" ON "stock_transfer_line" USING btree ("tenant_id","transfer_id","position");--> statement-breakpoint
CREATE UNIQUE INDEX "stock_transfer_line_product_idx" ON "stock_transfer_line" USING btree ("tenant_id","transfer_id","product_id");--> statement-breakpoint
SELECT erp_protect_table('stock_transfer');
--> statement-breakpoint
SELECT erp_protect_table('stock_transfer_line');
