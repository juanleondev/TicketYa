ALTER TABLE "sunat_attempt" DROP CONSTRAINT "sunat_attempt_owner_check";--> statement-breakpoint
ALTER TABLE "sunat_file" DROP CONSTRAINT "sunat_file_owner_check";--> statement-breakpoint
DROP INDEX "sunat_pause_current_idx";--> statement-breakpoint
ALTER TABLE "sunat_pause" ALTER COLUMN "document_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "sunat_attempt" ADD COLUMN "guide_id" uuid;--> statement-breakpoint
ALTER TABLE "sunat_file" ADD COLUMN "guide_id" uuid;--> statement-breakpoint
ALTER TABLE "sunat_pause" ADD COLUMN "guide_id" uuid;--> statement-breakpoint
ALTER TABLE "sunat_attempt" ADD CONSTRAINT "sunat_attempt_guide_fk" FOREIGN KEY ("tenant_id","guide_id") REFERENCES "public"."despatch_guide"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sunat_file" ADD CONSTRAINT "sunat_file_guide_fk" FOREIGN KEY ("tenant_id","guide_id") REFERENCES "public"."despatch_guide"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sunat_pause" ADD CONSTRAINT "sunat_pause_guide_fk" FOREIGN KEY ("tenant_id","guide_id") REFERENCES "public"."despatch_guide"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "sunat_attempt_guide_idx" ON "sunat_attempt" USING btree ("tenant_id","guide_id","id") WHERE "sunat_attempt"."guide_id" is not null;--> statement-breakpoint
CREATE INDEX "sunat_file_guide_idx" ON "sunat_file" USING btree ("tenant_id","guide_id","id") WHERE "sunat_file"."guide_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "sunat_pause_current_guides_idx" ON "sunat_pause" USING btree ("tenant_id") WHERE "sunat_pause"."resumed_at" is null and "sunat_pause"."guide_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "sunat_pause_current_idx" ON "sunat_pause" USING btree ("tenant_id") WHERE "sunat_pause"."resumed_at" is null and "sunat_pause"."document_id" is not null;--> statement-breakpoint
ALTER TABLE "sunat_attempt" ADD CONSTRAINT "sunat_attempt_owner_check" CHECK (num_nonnulls("sunat_attempt"."document_id", "sunat_attempt"."void_id", "sunat_attempt"."guide_id") = 1);--> statement-breakpoint
ALTER TABLE "sunat_file" ADD CONSTRAINT "sunat_file_owner_check" CHECK (num_nonnulls("sunat_file"."document_id", "sunat_file"."void_id", "sunat_file"."guide_id") = 1);--> statement-breakpoint
ALTER TABLE "sunat_pause" ADD CONSTRAINT "sunat_pause_owner_check" CHECK (num_nonnulls("sunat_pause"."document_id", "sunat_pause"."guide_id") = 1);