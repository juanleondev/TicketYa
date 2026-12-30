CREATE TABLE "register_sale_document" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"register_sale_id" uuid NOT NULL,
	"document_id" uuid NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "register_sale_document_tenant_id_key" UNIQUE("tenant_id","id")
);
--> statement-breakpoint
ALTER TABLE "register_sale" DROP CONSTRAINT "register_sale_problem_check";--> statement-breakpoint
ALTER TABLE "register_sale_document" ADD CONSTRAINT "register_sale_document_tenant_id_company_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."company"("tenant_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "register_sale_document" ADD CONSTRAINT "register_sale_document_sale_fk" FOREIGN KEY ("tenant_id","register_sale_id") REFERENCES "public"."register_sale"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "register_sale_document" ADD CONSTRAINT "register_sale_document_document_fk" FOREIGN KEY ("tenant_id","document_id") REFERENCES "public"."sales_document"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "register_sale_document_document_idx" ON "register_sale_document" USING btree ("tenant_id","document_id");--> statement-breakpoint
CREATE INDEX "register_sale_document_sale_idx" ON "register_sale_document" USING btree ("tenant_id","register_sale_id");--> statement-breakpoint
ALTER TABLE "register_sale" ADD CONSTRAINT "register_sale_problem_check" CHECK (("register_sale"."document_problem" is null) = ("register_sale"."document_problem_detail" is null)
        and ("register_sale"."document_problem" is null or ("register_sale"."status" in ('to_invoice', 'void_pending') and "register_sale"."document_problem" in ('customer', 'amounts', 'other', 'document'))));--> statement-breakpoint
SELECT erp_protect_ledger('register_sale_document');
--> statement-breakpoint
INSERT INTO "register_sale_document" ("id", "tenant_id", "register_sale_id", "document_id")
SELECT gen_random_uuid(), "tenant_id", "id", "document_id" FROM "register_sale" WHERE "document_id" IS NOT NULL;
