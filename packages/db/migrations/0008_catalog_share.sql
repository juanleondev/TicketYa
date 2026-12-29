CREATE TABLE `catalog_share` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`partner_tenant_id` text,
	`invite_code_hash` text,
	`invite_expires_at` integer NOT NULL,
	`accepted_at` integer,
	`revoked_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`tenant_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`partner_tenant_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `catalog_share_code_idx` ON `catalog_share` (`invite_code_hash`);--> statement-breakpoint
CREATE INDEX `catalog_share_tenant_idx` ON `catalog_share` (`tenant_id`);--> statement-breakpoint
CREATE INDEX `catalog_share_partner_idx` ON `catalog_share` (`partner_tenant_id`);--> statement-breakpoint
CREATE INDEX `product_alias_idx` ON `product` (`tenant_id`,`alias`);