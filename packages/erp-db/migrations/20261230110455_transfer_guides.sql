ALTER TABLE "despatch_guide" DROP CONSTRAINT "despatch_guide_reason_check";--> statement-breakpoint
ALTER TABLE "despatch_guide" ALTER COLUMN "recipient_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "despatch_guide" ADD COLUMN "transfer_id" uuid;--> statement-breakpoint
ALTER TABLE "despatch_guide" ADD COLUMN "destination_establishment_code" text;--> statement-breakpoint
ALTER TABLE "despatch_guide" ADD CONSTRAINT "despatch_guide_transfer_fk" FOREIGN KEY ("tenant_id","transfer_id") REFERENCES "public"."stock_transfer"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "despatch_guide_transfer_idx" ON "despatch_guide" USING btree ("tenant_id","transfer_id");--> statement-breakpoint
ALTER TABLE "despatch_guide" ADD CONSTRAINT "despatch_guide_transfer_check" CHECK (("despatch_guide"."reason" = 'branch_transfer') = ("despatch_guide"."transfer_id" is not null)
        and ("despatch_guide"."reason" = 'branch_transfer') = ("despatch_guide"."recipient_id" is null)
        and ("despatch_guide"."reason" = 'branch_transfer') = ("despatch_guide"."destination_establishment_code" is not null)
        and not ("despatch_guide"."reason" = 'branch_transfer' and "despatch_guide"."moves_stock"));--> statement-breakpoint
ALTER TABLE "despatch_guide" ADD CONSTRAINT "despatch_guide_reason_check" CHECK ("despatch_guide"."reason" in ('sale', 'branch_transfer', 'other') and ("despatch_guide"."reason" = 'other') = ("despatch_guide"."reason_text" is not null)
        and ("despatch_guide"."reason" = 'sale' or "despatch_guide"."sales_document_id" is null));