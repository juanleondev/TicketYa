CREATE TABLE "party" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"doc_type" text NOT NULL,
	"doc_number" text NOT NULL,
	"name" text NOT NULL,
	"trade_name" text,
	"address" text,
	"ubigeo" text,
	"contact_name" text,
	"contact_phone" text,
	"contact_email" text,
	"tax_status" text,
	"tax_condition" text,
	"tax_checked_at" timestamp (3) with time zone,
	"is_customer" boolean NOT NULL,
	"seller_name" text,
	"payment_term_days" integer DEFAULT 0 NOT NULL,
	"credit_limit" numeric(14, 2) DEFAULT '0.00' NOT NULL,
	"is_supplier" boolean NOT NULL,
	"supplier_currency" text DEFAULT 'PEN' NOT NULL,
	"search_text" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp (3) with time zone,
	"deleted_by" text,
	CONSTRAINT "party_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "party_document_check" CHECK (case "party"."doc_type" when 'ruc' then "party"."doc_number" ~ '^[0-9]{11}$' when 'dni' then "party"."doc_number" ~ '^[0-9]{8}$'
        else "party"."doc_type" in ('ce', 'passport') and "party"."doc_number" ~ '^[A-Z0-9]{4,12}$' end),
	CONSTRAINT "party_role_check" CHECK ("party"."is_customer" or "party"."is_supplier"),
	CONSTRAINT "party_ubigeo_check" CHECK ("party"."ubigeo" ~ '^[0-9]{6}$'),
	CONSTRAINT "party_credit_check" CHECK ("party"."payment_term_days" >= 0 and "party"."credit_limit" >= 0),
	CONSTRAINT "party_currency_check" CHECK ("party"."supplier_currency" in ('PEN', 'USD'))
);
--> statement-breakpoint
CREATE TABLE "party_address" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"party_id" uuid NOT NULL,
	"label" text,
	"address" text NOT NULL,
	"ubigeo" text,
	"reference" text,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp (3) with time zone,
	"deleted_by" text,
	CONSTRAINT "party_address_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "party_address_ubigeo_check" CHECK ("party_address"."ubigeo" ~ '^[0-9]{6}$')
);
--> statement-breakpoint
ALTER TABLE "party" ADD CONSTRAINT "party_tenant_id_company_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."company"("tenant_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "party_address" ADD CONSTRAINT "party_address_tenant_id_company_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."company"("tenant_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "party_address" ADD CONSTRAINT "party_address_party_fk" FOREIGN KEY ("tenant_id","party_id") REFERENCES "public"."party"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "party_document_idx" ON "party" USING btree ("tenant_id","doc_type","doc_number") WHERE "party"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX "party_name_idx" ON "party" USING btree ("tenant_id","name" collate "es-x-icu","id");--> statement-breakpoint
CREATE INDEX "party_address_party_idx" ON "party_address" USING btree ("tenant_id","party_id","id");--> statement-breakpoint
SELECT erp_protect_table('party');
--> statement-breakpoint
SELECT erp_protect_table('party_address');
