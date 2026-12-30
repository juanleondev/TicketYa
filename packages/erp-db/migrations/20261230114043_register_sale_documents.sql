ALTER TABLE "register_sale" DROP CONSTRAINT "register_sale_status_check";--> statement-breakpoint
ALTER TABLE "register_sale" DROP CONSTRAINT "register_sale_void_check";--> statement-breakpoint
ALTER TABLE "register_sale" DROP CONSTRAINT "register_sale_branch_check";--> statement-breakpoint
ALTER TABLE "register_sale" ADD COLUMN "document_id" uuid;--> statement-breakpoint
ALTER TABLE "register_sale" ADD COLUMN "document_problem" text;--> statement-breakpoint
ALTER TABLE "register_sale" ADD COLUMN "document_problem_detail" text;--> statement-breakpoint
ALTER TABLE "register_sale" ADD COLUMN "document_tried_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "register_sale" ADD CONSTRAINT "register_sale_document_fk" FOREIGN KEY ("tenant_id","document_id") REFERENCES "public"."sales_document"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "register_sale_sold_idx" ON "register_sale" USING btree ("tenant_id","sold_at","id");--> statement-breakpoint
CREATE INDEX "register_sale_number_idx" ON "register_sale" USING btree ("tenant_id","series","number");--> statement-breakpoint
CREATE UNIQUE INDEX "register_sale_document_idx" ON "register_sale" USING btree ("tenant_id","document_id");--> statement-breakpoint
CREATE INDEX "register_sale_pending_idx" ON "register_sale" USING btree ("tenant_id","document_tried_at") WHERE "register_sale"."status" = 'to_invoice' and "register_sale"."requested_document" is not null;--> statement-breakpoint
ALTER TABLE "register_sale" ADD CONSTRAINT "register_sale_invoiced_check" CHECK (case when "register_sale"."status" in ('invoiced', 'void_pending') then "register_sale"."document_id" is not null else "register_sale"."document_id" is null or "register_sale"."status" = 'voided' end);--> statement-breakpoint
ALTER TABLE "register_sale" ADD CONSTRAINT "register_sale_problem_check" CHECK (("register_sale"."document_problem" is null) = ("register_sale"."document_problem_detail" is null)
        and ("register_sale"."document_problem" is null or ("register_sale"."status" = 'to_invoice' and "register_sale"."document_problem" in ('customer', 'amounts', 'other'))));--> statement-breakpoint
ALTER TABLE "register_sale" ADD CONSTRAINT "register_sale_status_check" CHECK ("register_sale"."status" in ('awaiting_sale', 'waiting', 'to_invoice', 'invoiced', 'void_pending', 'voided'));--> statement-breakpoint
ALTER TABLE "register_sale" ADD CONSTRAINT "register_sale_void_check" CHECK (num_nulls("register_sale"."voided_at", "register_sale"."void_reason") = case when "register_sale"."status" in ('awaiting_sale', 'void_pending', 'voided') then 0 else 2 end);--> statement-breakpoint
ALTER TABLE "register_sale" ADD CONSTRAINT "register_sale_branch_check" CHECK ("register_sale"."status" not in ('to_invoice', 'invoiced', 'void_pending') or "register_sale"."branch_id" is not null);