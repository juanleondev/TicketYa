CREATE TABLE `held_sale_note` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`store_id` text NOT NULL,
	`register_id` text NOT NULL,
	`series` text NOT NULL,
	`number` integer NOT NULL,
	`seller_id` text NOT NULL,
	`total` integer DEFAULT 0 NOT NULL,
	`issued_at` integer NOT NULL,
	`data` text NOT NULL,
	`resolution` text,
	`resolved_at` integer,
	`resolved_by` text,
	`discard_reason` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`tenant_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`register_id`) REFERENCES `register`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`seller_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`resolved_by`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `held_sale_note_resolution_idx` ON `held_sale_note` (`tenant_id`,`resolution`,`issued_at`);--> statement-breakpoint
ALTER TABLE `register` ADD `last_sync_at` integer;