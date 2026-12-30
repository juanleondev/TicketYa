CREATE TABLE "sales_void" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"document_id" uuid NOT NULL,
	"reason" text NOT NULL,
	"goods_left" boolean NOT NULL,
	"requested_by" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"send_next_at" timestamp (3) with time zone DEFAULT now(),
	"send_tries" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sales_void_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "sales_void_status_check" CHECK ("sales_void"."status" in ('pending', 'sending', 'processing', 'unknown', 'needs_fix', 'done', 'refused', 'late'))
);
--> statement-breakpoint
CREATE TABLE "sunat_notice_count" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"kind" text NOT NULL,
	"day" date NOT NULL,
	"last" integer NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sunat_notice_count_check" CHECK ("sunat_notice_count"."kind" in ('factura', 'boleta') and "sunat_notice_count"."last" between 1 and 99999)
);
--> statement-breakpoint
ALTER TABLE "sunat_attempt" ALTER COLUMN "document_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "sunat_file" ALTER COLUMN "document_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "sunat_attempt" ADD COLUMN "void_id" uuid;--> statement-breakpoint
ALTER TABLE "sunat_file" ADD COLUMN "void_id" uuid;--> statement-breakpoint
ALTER TABLE "sales_void" ADD CONSTRAINT "sales_void_tenant_id_company_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."company"("tenant_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_void" ADD CONSTRAINT "sales_void_document_fk" FOREIGN KEY ("tenant_id","document_id") REFERENCES "public"."sales_document"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sunat_notice_count" ADD CONSTRAINT "sunat_notice_count_tenant_id_company_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."company"("tenant_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "sales_void_document_idx" ON "sales_void" USING btree ("tenant_id","document_id");--> statement-breakpoint
CREATE UNIQUE INDEX "sales_void_current_idx" ON "sales_void" USING btree ("tenant_id","document_id") WHERE "sales_void"."status" not in ('refused', 'late');--> statement-breakpoint
CREATE INDEX "sales_void_send_idx" ON "sales_void" USING btree ("send_next_at") WHERE "sales_void"."send_next_at" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "sunat_notice_count_day_idx" ON "sunat_notice_count" USING btree ("tenant_id","kind","day");--> statement-breakpoint
ALTER TABLE "sunat_attempt" ADD CONSTRAINT "sunat_attempt_void_fk" FOREIGN KEY ("tenant_id","void_id") REFERENCES "public"."sales_void"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sunat_file" ADD CONSTRAINT "sunat_file_void_fk" FOREIGN KEY ("tenant_id","void_id") REFERENCES "public"."sales_void"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "sunat_attempt_void_idx" ON "sunat_attempt" USING btree ("tenant_id","void_id","id") WHERE "sunat_attempt"."void_id" is not null;--> statement-breakpoint
CREATE INDEX "sunat_file_void_idx" ON "sunat_file" USING btree ("tenant_id","void_id","id") WHERE "sunat_file"."void_id" is not null;--> statement-breakpoint
ALTER TABLE "sunat_attempt" ADD CONSTRAINT "sunat_attempt_owner_check" CHECK (num_nonnulls("sunat_attempt"."document_id", "sunat_attempt"."void_id") = 1);--> statement-breakpoint
ALTER TABLE "sunat_file" ADD CONSTRAINT "sunat_file_owner_check" CHECK (num_nonnulls("sunat_file"."document_id", "sunat_file"."void_id") = 1);--> statement-breakpoint
SELECT erp_protect_table('sales_void');
--> statement-breakpoint
SELECT erp_protect_table('sunat_notice_count');
