CREATE TABLE "sunat_answer" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"attempt_id" uuid NOT NULL,
	"outcome" text NOT NULL,
	"detail" jsonb NOT NULL,
	"receipt_name" text,
	"receipt" "bytea",
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sunat_answer_receipt_check" CHECK (("sunat_answer"."receipt" is null) = ("sunat_answer"."receipt_name" is null))
);
--> statement-breakpoint
CREATE TABLE "sunat_attempt" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"document_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"file_id" uuid,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sunat_attempt_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "sunat_attempt_kind_check" CHECK ("sunat_attempt"."kind" in ('send', 'lookup'))
);
--> statement-breakpoint
CREATE TABLE "sunat_fake" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"key" text NOT NULL,
	"value" text,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sunat_file" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"document_id" uuid NOT NULL,
	"account_id" uuid,
	"file_name" text NOT NULL,
	"xml" text NOT NULL,
	"hash" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sunat_file_tenant_id_key" UNIQUE("tenant_id","id")
);
--> statement-breakpoint
CREATE TABLE "sunat_pause" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"document_id" uuid NOT NULL,
	"issues" jsonb NOT NULL,
	"resumed_at" timestamp (3) with time zone,
	"resumed_by" text,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sunat_pause_resumed_check" CHECK (("sunat_pause"."resumed_at" is null) = ("sunat_pause"."resumed_by" is null))
);
--> statement-breakpoint
ALTER TABLE "sales_document" ADD COLUMN "send_next_at" timestamp (3) with time zone DEFAULT now();--> statement-breakpoint
ALTER TABLE "sales_document" ADD COLUMN "send_tries" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "sunat_answer" ADD CONSTRAINT "sunat_answer_tenant_id_company_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."company"("tenant_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sunat_answer" ADD CONSTRAINT "sunat_answer_attempt_fk" FOREIGN KEY ("tenant_id","attempt_id") REFERENCES "public"."sunat_attempt"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sunat_attempt" ADD CONSTRAINT "sunat_attempt_tenant_id_company_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."company"("tenant_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sunat_attempt" ADD CONSTRAINT "sunat_attempt_document_fk" FOREIGN KEY ("tenant_id","document_id") REFERENCES "public"."sales_document"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sunat_attempt" ADD CONSTRAINT "sunat_attempt_file_fk" FOREIGN KEY ("tenant_id","file_id") REFERENCES "public"."sunat_file"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sunat_fake" ADD CONSTRAINT "sunat_fake_tenant_id_company_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."company"("tenant_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sunat_file" ADD CONSTRAINT "sunat_file_tenant_id_company_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."company"("tenant_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sunat_file" ADD CONSTRAINT "sunat_file_document_fk" FOREIGN KEY ("tenant_id","document_id") REFERENCES "public"."sales_document"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sunat_file" ADD CONSTRAINT "sunat_file_account_fk" FOREIGN KEY ("tenant_id","account_id") REFERENCES "public"."sunat_account"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sunat_pause" ADD CONSTRAINT "sunat_pause_tenant_id_company_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."company"("tenant_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sunat_pause" ADD CONSTRAINT "sunat_pause_document_fk" FOREIGN KEY ("tenant_id","document_id") REFERENCES "public"."sales_document"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "sunat_answer_attempt_idx" ON "sunat_answer" USING btree ("tenant_id","attempt_id");--> statement-breakpoint
CREATE INDEX "sunat_attempt_document_idx" ON "sunat_attempt" USING btree ("tenant_id","document_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "sunat_fake_key_idx" ON "sunat_fake" USING btree ("tenant_id","key");--> statement-breakpoint
CREATE INDEX "sunat_file_document_idx" ON "sunat_file" USING btree ("tenant_id","document_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "sunat_pause_current_idx" ON "sunat_pause" USING btree ("tenant_id") WHERE "sunat_pause"."resumed_at" is null;--> statement-breakpoint
CREATE INDEX "sales_document_send_idx" ON "sales_document" USING btree ("send_next_at") WHERE "sales_document"."send_next_at" is not null;--> statement-breakpoint
SELECT erp_protect_ledger('sunat_file');
--> statement-breakpoint
SELECT erp_protect_ledger('sunat_attempt');
--> statement-breakpoint
SELECT erp_protect_ledger('sunat_answer');
--> statement-breakpoint
SELECT erp_protect_table('sunat_pause');
--> statement-breakpoint
SELECT erp_protect_table('sunat_fake');
