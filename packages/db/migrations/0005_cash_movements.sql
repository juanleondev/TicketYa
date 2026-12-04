CREATE TABLE `cash_movement` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`store_id` text NOT NULL,
	`register_id` text NOT NULL,
	`user_id` text NOT NULL,
	`direction` text NOT NULL,
	`reason` text NOT NULL,
	`amount` integer DEFAULT 0 NOT NULL,
	`counterparty` text,
	`note` text,
	`related_movement_id` text,
	`status` text DEFAULT 'active' NOT NULL,
	`occurred_at` integer NOT NULL,
	`received_at` integer NOT NULL,
	`voided_at` integer,
	`voided_by` text,
	`void_reason` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`tenant_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`store_id`) REFERENCES `store`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`register_id`) REFERENCES `register`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`related_movement_id`) REFERENCES `cash_movement`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`voided_by`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `cash_movement_register_idx` ON `cash_movement` (`tenant_id`,`register_id`,`occurred_at`);--> statement-breakpoint
CREATE INDEX `cash_movement_reason_idx` ON `cash_movement` (`tenant_id`,`reason`,`status`);--> statement-breakpoint
CREATE INDEX `cash_movement_related_idx` ON `cash_movement` (`related_movement_id`);