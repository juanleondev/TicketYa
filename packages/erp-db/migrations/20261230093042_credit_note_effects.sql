CREATE TABLE "receivable_credit" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"receivable_id" uuid NOT NULL,
	"document_id" uuid NOT NULL,
	"reduces" numeric(14, 2) NOT NULL,
	"to_return" numeric(14, 2) NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "receivable_credit_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "receivable_credit_amount_check" CHECK (least("receivable_credit"."reduces", "receivable_credit"."to_return") >= 0 and "receivable_credit"."reduces" + "receivable_credit"."to_return" > 0)
);
--> statement-breakpoint
ALTER TABLE "receivable" DROP CONSTRAINT "receivable_amount_check";--> statement-breakpoint
DROP INDEX "receivable_debt_idx";--> statement-breakpoint
ALTER TABLE "receivable" ADD COLUMN "credited" numeric(14, 2) DEFAULT '0.00' NOT NULL;--> statement-breakpoint
ALTER TABLE "receivable_credit" ADD CONSTRAINT "receivable_credit_tenant_id_company_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."company"("tenant_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "receivable_credit" ADD CONSTRAINT "receivable_credit_receivable_fk" FOREIGN KEY ("tenant_id","receivable_id") REFERENCES "public"."receivable"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "receivable_credit" ADD CONSTRAINT "receivable_credit_document_fk" FOREIGN KEY ("tenant_id","document_id") REFERENCES "public"."sales_document"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "receivable_credit_document_idx" ON "receivable_credit" USING btree ("tenant_id","document_id");--> statement-breakpoint
CREATE INDEX "receivable_credit_receivable_idx" ON "receivable_credit" USING btree ("tenant_id","receivable_id");--> statement-breakpoint
CREATE INDEX "receivable_debt_idx" ON "receivable" USING btree ("tenant_id","customer_id") WHERE "receivable"."paid" + "receivable"."credited" < "receivable"."amount";--> statement-breakpoint
ALTER TABLE "receivable" ADD CONSTRAINT "receivable_amount_check" CHECK ("receivable"."amount" > 0 and least("receivable"."paid", "receivable"."credited") >= 0 and "receivable"."paid" + "receivable"."credited" <= "receivable"."amount");--> statement-breakpoint
SELECT erp_protect_ledger('receivable_credit');
