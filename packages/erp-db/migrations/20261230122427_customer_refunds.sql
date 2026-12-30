CREATE TABLE "customer_refund" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"branch_id" uuid NOT NULL,
	"credit_id" uuid NOT NULL,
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
	CONSTRAINT "customer_refund_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "customer_refund_check" CHECK ("customer_refund"."amount" > 0 and "customer_refund"."method" in ('cash', 'wallet', 'card', 'transfer', 'other')),
	CONSTRAINT "customer_refund_void_check" CHECK (num_nulls("customer_refund"."voided_at", "customer_refund"."voided_by", "customer_refund"."void_reason") in (0, 3))
);
--> statement-breakpoint
ALTER TABLE "customer_refund" ADD CONSTRAINT "customer_refund_tenant_id_company_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."company"("tenant_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_refund" ADD CONSTRAINT "customer_refund_branch_fk" FOREIGN KEY ("tenant_id","branch_id") REFERENCES "public"."branch"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_refund" ADD CONSTRAINT "customer_refund_credit_fk" FOREIGN KEY ("tenant_id","credit_id") REFERENCES "public"."receivable_credit"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "customer_refund_credit_idx" ON "customer_refund" USING btree ("tenant_id","credit_id");--> statement-breakpoint
CREATE INDEX "customer_refund_date_idx" ON "customer_refund" USING btree ("tenant_id","refunded_date");--> statement-breakpoint
SELECT erp_protect_table('customer_refund');
