CREATE TABLE "sunat_account" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"sol_user" text NOT NULL,
	"secrets" "bytea" NOT NULL,
	"ruc" text NOT NULL,
	"names_ruc" boolean NOT NULL,
	"valid_from" timestamp (3) with time zone NOT NULL,
	"valid_to" timestamp (3) with time zone NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp (3) with time zone,
	"deleted_by" text,
	CONSTRAINT "sunat_account_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "sunat_account_secrets_check" CHECK (octet_length("sunat_account"."secrets") <= 65536)
);
--> statement-breakpoint
ALTER TABLE "sunat_account" ADD CONSTRAINT "sunat_account_tenant_id_company_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."company"("tenant_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "sunat_account_current_idx" ON "sunat_account" USING btree ("tenant_id") WHERE "sunat_account"."deleted_at" is null;--> statement-breakpoint
SELECT erp_protect_table('sunat_account');
