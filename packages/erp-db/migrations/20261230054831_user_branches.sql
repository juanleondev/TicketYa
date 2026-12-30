CREATE TABLE "user_branch" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"user_access_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp (3) with time zone,
	"deleted_by" text,
	CONSTRAINT "user_branch_tenant_id_key" UNIQUE("tenant_id","id")
);
--> statement-breakpoint
ALTER TABLE "user_access" ADD COLUMN "all_branches" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "user_branch" ADD CONSTRAINT "user_branch_tenant_id_company_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."company"("tenant_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_branch" ADD CONSTRAINT "user_branch_access_fk" FOREIGN KEY ("tenant_id","user_access_id") REFERENCES "public"."user_access"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_branch" ADD CONSTRAINT "user_branch_branch_fk" FOREIGN KEY ("tenant_id","branch_id") REFERENCES "public"."branch"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "user_branch_branch_idx" ON "user_branch" USING btree ("tenant_id","user_access_id","branch_id") WHERE "user_branch"."deleted_at" is null;
--> statement-breakpoint
SELECT erp_protect_table('user_branch');
