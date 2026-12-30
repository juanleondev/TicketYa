CREATE TABLE "document_link" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"document_id" uuid NOT NULL,
	"token" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp (3) with time zone,
	"deleted_by" text,
	CONSTRAINT "document_link_token_check" CHECK (length("document_link"."token") = 43)
);
--> statement-breakpoint
ALTER TABLE "document_delivery" DROP CONSTRAINT "document_delivery_method_check";--> statement-breakpoint
ALTER TABLE "document_link" ADD CONSTRAINT "document_link_tenant_id_company_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."company"("tenant_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_link" ADD CONSTRAINT "document_link_document_fk" FOREIGN KEY ("tenant_id","document_id") REFERENCES "public"."sales_document"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "document_link_current_idx" ON "document_link" USING btree ("tenant_id","document_id") WHERE "document_link"."deleted_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "document_link_token_idx" ON "document_link" USING btree ("token","tenant_id") WHERE "document_link"."deleted_at" is null;--> statement-breakpoint
ALTER TABLE "document_delivery" ADD CONSTRAINT "document_delivery_method_check" CHECK ("document_delivery"."method" in ('a4', '80mm', 'link'));--> statement-breakpoint
SELECT erp_protect_table('document_link');
