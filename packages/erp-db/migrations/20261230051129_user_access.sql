CREATE TABLE "user_access" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"user_id" text NOT NULL,
	"roles" text[] NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp (3) with time zone,
	"deleted_by" text,
	CONSTRAINT "user_access_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "user_access_roles_check" CHECK (cardinality("user_access"."roles") > 0)
);
--> statement-breakpoint
ALTER TABLE "user_access" ADD CONSTRAINT "user_access_tenant_id_company_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."company"("tenant_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "user_access_user_idx" ON "user_access" USING btree ("tenant_id","user_id") WHERE "user_access"."deleted_at" is null;
--> statement-breakpoint
SELECT erp_protect_table('user_access');
