CREATE TABLE "collection" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"branch_id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"currency" text NOT NULL,
	"method" text NOT NULL,
	"reference" text,
	"received_date" date NOT NULL,
	"total" numeric(14, 2) NOT NULL,
	"created_by" text NOT NULL,
	"voided_at" timestamp (3) with time zone,
	"voided_by" text,
	"void_reason" text,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp (3) with time zone,
	"deleted_by" text,
	CONSTRAINT "collection_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "collection_check" CHECK ("collection"."total" > 0 and "collection"."currency" in ('PEN', 'USD')
        and "collection"."method" in ('cash', 'wallet', 'card', 'transfer', 'other', 'retention')),
	CONSTRAINT "collection_void_check" CHECK (num_nulls("collection"."voided_at", "collection"."voided_by", "collection"."void_reason") in (0, 3))
);
--> statement-breakpoint
ALTER TABLE "receivable_payment" DROP CONSTRAINT "receivable_payment_check";--> statement-breakpoint
ALTER TABLE "receivable_payment" ADD COLUMN "collection_id" uuid;--> statement-breakpoint
ALTER TABLE "receivable_payment" ADD COLUMN "reverses_id" uuid;--> statement-breakpoint
ALTER TABLE "collection" ADD CONSTRAINT "collection_tenant_id_company_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."company"("tenant_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collection" ADD CONSTRAINT "collection_branch_fk" FOREIGN KEY ("tenant_id","branch_id") REFERENCES "public"."branch"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collection" ADD CONSTRAINT "collection_customer_fk" FOREIGN KEY ("tenant_id","customer_id") REFERENCES "public"."party"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "collection_customer_idx" ON "collection" USING btree ("tenant_id","customer_id","received_date");--> statement-breakpoint
CREATE INDEX "collection_date_idx" ON "collection" USING btree ("tenant_id","received_date");--> statement-breakpoint
ALTER TABLE "receivable_payment" ADD CONSTRAINT "receivable_payment_collection_fk" FOREIGN KEY ("tenant_id","collection_id") REFERENCES "public"."collection"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "receivable_payment" ADD CONSTRAINT "receivable_payment_reverses_fk" FOREIGN KEY ("tenant_id","reverses_id") REFERENCES "public"."receivable_payment"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "receivable_payment_collection_idx" ON "receivable_payment" USING btree ("tenant_id","collection_id");--> statement-breakpoint
CREATE UNIQUE INDEX "receivable_payment_reverses_idx" ON "receivable_payment" USING btree ("tenant_id","reverses_id");--> statement-breakpoint
ALTER TABLE "receivable_payment" ADD CONSTRAINT "receivable_payment_check" CHECK ("receivable_payment"."amount" <> 0 and ("receivable_payment"."amount" < 0) = ("receivable_payment"."reverses_id" is not null)
        and ("receivable_payment"."reverses_id" is null or "receivable_payment"."collection_id" is not null)
        and "receivable_payment"."method" in ('cash', 'wallet', 'card', 'transfer', 'other', 'retention'));--> statement-breakpoint
SELECT erp_protect_table('collection');
