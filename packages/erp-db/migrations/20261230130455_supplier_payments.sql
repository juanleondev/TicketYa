CREATE TABLE "supplier_payment" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"branch_id" uuid NOT NULL,
	"supplier_id" uuid NOT NULL,
	"currency" text NOT NULL,
	"method" text NOT NULL,
	"reference" text,
	"paid_date" date NOT NULL,
	"total" numeric(14, 2) NOT NULL,
	"created_by" text NOT NULL,
	"voided_at" timestamp (3) with time zone,
	"voided_by" text,
	"void_reason" text,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp (3) with time zone,
	"deleted_by" text,
	CONSTRAINT "supplier_payment_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "supplier_payment_check" CHECK ("supplier_payment"."total" > 0 and "supplier_payment"."currency" in ('PEN', 'USD')
        and "supplier_payment"."method" in ('cash', 'wallet', 'card', 'transfer', 'other')),
	CONSTRAINT "supplier_payment_void_check" CHECK (num_nulls("supplier_payment"."voided_at", "supplier_payment"."voided_by", "supplier_payment"."void_reason") in (0, 3))
);
--> statement-breakpoint
ALTER TABLE "payable_movement" DROP CONSTRAINT "payable_movement_reason_check";--> statement-breakpoint
DROP INDEX "payable_movement_source_idx";--> statement-breakpoint
ALTER TABLE "supplier_payment" ADD CONSTRAINT "supplier_payment_tenant_id_company_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."company"("tenant_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_payment" ADD CONSTRAINT "supplier_payment_branch_fk" FOREIGN KEY ("tenant_id","branch_id") REFERENCES "public"."branch"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_payment" ADD CONSTRAINT "supplier_payment_supplier_fk" FOREIGN KEY ("tenant_id","supplier_id") REFERENCES "public"."party"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "supplier_payment_supplier_idx" ON "supplier_payment" USING btree ("tenant_id","supplier_id","paid_date");--> statement-breakpoint
CREATE INDEX "supplier_payment_date_idx" ON "supplier_payment" USING btree ("tenant_id","paid_date");--> statement-breakpoint
CREATE UNIQUE INDEX "payable_movement_source_idx" ON "payable_movement" USING btree ("tenant_id","reason","source_id","payable_id") WHERE "payable_movement"."reverses_id" is null;--> statement-breakpoint
ALTER TABLE "payable_movement" ADD CONSTRAINT "payable_movement_reason_check" CHECK ("payable_movement"."reason" in ('purchase', 'supplier_credit_note', 'supplier_payment'));--> statement-breakpoint
SELECT erp_protect_table('supplier_payment');
