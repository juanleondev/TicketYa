CREATE TABLE "supplier_refund" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"branch_id" uuid NOT NULL,
	"purchase_id" uuid NOT NULL,
	"amount" numeric(14, 2) NOT NULL,
	"method" text NOT NULL,
	"reference" text,
	"refunded_date" date NOT NULL,
	"created_by" text NOT NULL,
	"voided_at" timestamp (3) with time zone,
	"voided_by" text,
	"void_reason" text,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp (3) with time zone,
	"deleted_by" text,
	CONSTRAINT "supplier_refund_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "supplier_refund_check" CHECK ("supplier_refund"."amount" > 0 and "supplier_refund"."method" in ('cash', 'wallet', 'card', 'transfer', 'other')),
	CONSTRAINT "supplier_refund_void_check" CHECK (num_nulls("supplier_refund"."voided_at", "supplier_refund"."voided_by", "supplier_refund"."void_reason") in (0, 3))
);
--> statement-breakpoint
ALTER TABLE "payable_movement" DROP CONSTRAINT "payable_movement_reason_check";--> statement-breakpoint
ALTER TABLE "supplier_refund" ADD CONSTRAINT "supplier_refund_tenant_id_company_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."company"("tenant_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_refund" ADD CONSTRAINT "supplier_refund_branch_fk" FOREIGN KEY ("tenant_id","branch_id") REFERENCES "public"."branch"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_refund" ADD CONSTRAINT "supplier_refund_purchase_fk" FOREIGN KEY ("tenant_id","purchase_id") REFERENCES "public"."purchase"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "supplier_refund_purchase_idx" ON "supplier_refund" USING btree ("tenant_id","purchase_id");--> statement-breakpoint
CREATE INDEX "supplier_refund_date_idx" ON "supplier_refund" USING btree ("tenant_id","refunded_date");--> statement-breakpoint
ALTER TABLE "payable_movement" ADD CONSTRAINT "payable_movement_reason_check" CHECK ("payable_movement"."reason" in ('purchase', 'supplier_credit_note', 'supplier_payment', 'supplier_refund'));--> statement-breakpoint
SELECT erp_protect_table('supplier_refund');
