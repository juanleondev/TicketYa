CREATE TABLE `payment_voucher` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`register_id` text NOT NULL,
	`source` text NOT NULL,
	`file_key` text NOT NULL,
	`content_type` text NOT NULL,
	`size` integer NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`tenant_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`register_id`) REFERENCES `register`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `payment_voucher_register_idx` ON `payment_voucher` (`tenant_id`,`register_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `companion_link` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`register_id` text NOT NULL,
	`pair_code_hash` text,
	`pair_code_expires_at` integer NOT NULL,
	`token_hash` text,
	`claimed_at` integer,
	`expires_at` integer,
	`revoked_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`tenant_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`register_id`) REFERENCES `register`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `companion_link_pair_code_idx` ON `companion_link` (`pair_code_hash`);--> statement-breakpoint
CREATE UNIQUE INDEX `companion_link_token_idx` ON `companion_link` (`token_hash`);--> statement-breakpoint
CREATE INDEX `companion_link_register_idx` ON `companion_link` (`tenant_id`,`register_id`);--> statement-breakpoint
ALTER TABLE `sale_note_payment` ADD `voucher_id` text;