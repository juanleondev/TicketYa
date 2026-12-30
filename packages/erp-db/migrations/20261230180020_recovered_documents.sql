CREATE TABLE "recovered_document" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"sale_note_id" uuid NOT NULL,
	"type" text NOT NULL,
	"series" text,
	"number" integer,
	"issued_at" timestamp (3) with time zone,
	"total" numeric(14, 2) NOT NULL,
	"problem" text,
	"in_conflict" boolean DEFAULT false NOT NULL,
	"links" integer DEFAULT 0 NOT NULL,
	"document_id" uuid,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "recovered_document_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "recovered_document_type_check" CHECK ("recovered_document"."type" in ('factura', 'boleta', 'factura_credit_note', 'boleta_credit_note')),
	CONSTRAINT "recovered_document_number_check" CHECK ("recovered_document"."number" > 0 and "recovered_document"."total" >= 0),
	CONSTRAINT "recovered_document_problem_check" CHECK (num_nulls("recovered_document"."series", "recovered_document"."number") = 0 or (num_nulls("recovered_document"."series", "recovered_document"."number") = 2 and "recovered_document"."problem" is not null))
);
--> statement-breakpoint
ALTER TABLE "recovered_document" ADD CONSTRAINT "recovered_document_tenant_id_company_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."company"("tenant_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recovered_document" ADD CONSTRAINT "recovered_document_document_fk" FOREIGN KEY ("tenant_id","document_id") REFERENCES "public"."sales_document"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "recovered_document_number_idx" ON "recovered_document" USING btree ("tenant_id","series","number");--> statement-breakpoint
CREATE UNIQUE INDEX "recovered_document_problem_idx" ON "recovered_document" USING btree ("tenant_id","sale_note_id") WHERE "recovered_document"."number" is null;--> statement-breakpoint
CREATE INDEX "recovered_document_document_idx" ON "recovered_document" USING btree ("tenant_id","document_id");--> statement-breakpoint
CREATE INDEX "recovered_document_sale_idx" ON "recovered_document" USING btree ("tenant_id","sale_note_id");--> statement-breakpoint
SELECT erp_protect_table('recovered_document');
