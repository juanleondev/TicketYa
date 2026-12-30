CREATE TABLE "document_delivery" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"document_id" uuid NOT NULL,
	"method" text NOT NULL,
	"delivered_by" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "document_delivery_method_check" CHECK ("document_delivery"."method" in ('a4', '80mm'))
);
--> statement-breakpoint
ALTER TABLE "document_delivery" ADD CONSTRAINT "document_delivery_tenant_id_company_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."company"("tenant_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_delivery" ADD CONSTRAINT "document_delivery_document_fk" FOREIGN KEY ("tenant_id","document_id") REFERENCES "public"."sales_document"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "document_delivery_document_idx" ON "document_delivery" USING btree ("tenant_id","document_id","id");--> statement-breakpoint
SELECT erp_protect_ledger('document_delivery');
