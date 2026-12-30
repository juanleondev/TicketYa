CREATE TABLE "sunat_alert" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"document_id" uuid NOT NULL,
	"reason" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sunat_alert_reason_check" CHECK ("sunat_alert"."reason" in ('delayed', 'due_soon', 'late', 'rejected', 'needs_fix', 'conflict'))
);
--> statement-breakpoint
DROP INDEX "sales_document_unresolved_idx";--> statement-breakpoint
ALTER TABLE "sunat_alert" ADD CONSTRAINT "sunat_alert_tenant_id_company_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."company"("tenant_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sunat_alert" ADD CONSTRAINT "sunat_alert_document_fk" FOREIGN KEY ("tenant_id","document_id") REFERENCES "public"."sales_document"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "sunat_alert_once_idx" ON "sunat_alert" USING btree ("tenant_id","document_id","reason");--> statement-breakpoint
CREATE INDEX "sales_document_unresolved_idx" ON "sales_document" USING btree ("tenant_id","status","branch_id") WHERE "sales_document"."status" in ('pending', 'sending', 'processing', 'unknown', 'needs_fix', 'conflict', 'rejected');--> statement-breakpoint
SELECT erp_protect_ledger('sunat_alert');
