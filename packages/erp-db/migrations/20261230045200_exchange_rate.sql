CREATE TABLE "exchange_rate" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"date" date NOT NULL,
	"buy" numeric(6, 3) NOT NULL,
	"sell" numeric(6, 3) NOT NULL,
	"source" text NOT NULL,
	"entered_by" text,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp (3) with time zone,
	"deleted_by" text,
	CONSTRAINT "exchange_rate_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "exchange_rate_value_check" CHECK ("exchange_rate"."buy" > 0 and "exchange_rate"."sell" >= "exchange_rate"."buy"),
	CONSTRAINT "exchange_rate_source_check" CHECK ("exchange_rate"."source" in ('sunat', 'manual') and ("exchange_rate"."source" = 'manual') = ("exchange_rate"."entered_by" is not null))
);
--> statement-breakpoint
ALTER TABLE "exchange_rate" ADD CONSTRAINT "exchange_rate_tenant_id_company_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."company"("tenant_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "exchange_rate_date_idx" ON "exchange_rate" USING btree ("tenant_id","date") WHERE "exchange_rate"."deleted_at" is null;--> statement-breakpoint
SELECT erp_protect_table('exchange_rate');
