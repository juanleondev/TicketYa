CREATE TABLE "sunat_guide_account" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"client_id" text NOT NULL,
	"secrets" "bytea" NOT NULL,
	"ruc" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp (3) with time zone,
	"deleted_by" text,
	CONSTRAINT "sunat_guide_account_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "sunat_guide_account_secrets_check" CHECK (octet_length("sunat_guide_account"."secrets") <= 4096)
);
--> statement-breakpoint
ALTER TABLE "sunat_guide_account" ADD CONSTRAINT "sunat_guide_account_tenant_id_company_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."company"("tenant_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "sunat_guide_account_current_idx" ON "sunat_guide_account" USING btree ("tenant_id") WHERE "sunat_guide_account"."deleted_at" is null;--> statement-breakpoint
SELECT erp_protect_table('sunat_guide_account');
