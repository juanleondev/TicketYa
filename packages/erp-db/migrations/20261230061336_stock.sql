CREATE TABLE "stock_balance" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"product_id" uuid NOT NULL,
	"warehouse_id" uuid NOT NULL,
	"quantity" numeric(14, 4) DEFAULT '0' NOT NULL,
	"last_sequence" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "stock_movement" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"product_id" uuid NOT NULL,
	"warehouse_id" uuid NOT NULL,
	"sequence" integer NOT NULL,
	"quantity" numeric(14, 4) NOT NULL,
	"balance" numeric(14, 4) NOT NULL,
	"unit_cost" numeric(18, 7),
	"unit_name" text NOT NULL,
	"unit_sunat_code" text NOT NULL,
	"reason" text NOT NULL,
	"source_type" text NOT NULL,
	"source_id" text NOT NULL,
	"source_line" text NOT NULL,
	"reverses_id" uuid,
	"occurred_at" timestamp (3) with time zone NOT NULL,
	"user_id" text,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_movement_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "stock_movement_quantity_check" CHECK ("stock_movement"."quantity" <> 0),
	CONSTRAINT "stock_movement_reason_check" CHECK (case
        when "stock_movement"."reason" in ('purchase', 'sale_return', 'transfer_in') then ("stock_movement"."quantity" > 0) = ("stock_movement"."reverses_id" is null)
        when "stock_movement"."reason" in ('sale', 'purchase_return', 'transfer_out') then ("stock_movement"."quantity" < 0) = ("stock_movement"."reverses_id" is null)
        else "stock_movement"."reason" in ('adjustment', 'count') end),
	CONSTRAINT "stock_movement_sequence_check" CHECK ("stock_movement"."sequence" > 0),
	CONSTRAINT "stock_movement_cost_check" CHECK ("stock_movement"."unit_cost" >= 0)
);
--> statement-breakpoint
ALTER TABLE "company" ADD COLUMN "allow_negative_stock" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "stock_balance" ADD CONSTRAINT "stock_balance_tenant_id_company_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."company"("tenant_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_balance" ADD CONSTRAINT "stock_balance_product_fk" FOREIGN KEY ("tenant_id","product_id") REFERENCES "public"."product"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_balance" ADD CONSTRAINT "stock_balance_warehouse_fk" FOREIGN KEY ("tenant_id","warehouse_id") REFERENCES "public"."warehouse"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movement" ADD CONSTRAINT "stock_movement_tenant_id_company_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."company"("tenant_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movement" ADD CONSTRAINT "stock_movement_product_fk" FOREIGN KEY ("tenant_id","product_id") REFERENCES "public"."product"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movement" ADD CONSTRAINT "stock_movement_warehouse_fk" FOREIGN KEY ("tenant_id","warehouse_id") REFERENCES "public"."warehouse"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movement" ADD CONSTRAINT "stock_movement_reverses_fk" FOREIGN KEY ("tenant_id","reverses_id") REFERENCES "public"."stock_movement"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "stock_balance_product_idx" ON "stock_balance" USING btree ("tenant_id","product_id","warehouse_id");--> statement-breakpoint
CREATE INDEX "stock_balance_warehouse_idx" ON "stock_balance" USING btree ("tenant_id","warehouse_id");--> statement-breakpoint
CREATE UNIQUE INDEX "stock_movement_sequence_idx" ON "stock_movement" USING btree ("tenant_id","product_id","warehouse_id","sequence");--> statement-breakpoint
CREATE UNIQUE INDEX "stock_movement_source_idx" ON "stock_movement" USING btree ("tenant_id","source_type","source_id","source_line","reason") WHERE "stock_movement"."reverses_id" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "stock_movement_reverses_idx" ON "stock_movement" USING btree ("tenant_id","reverses_id");--> statement-breakpoint
SELECT erp_protect_ledger('stock_movement');
--> statement-breakpoint
SELECT erp_protect_table('stock_balance');
