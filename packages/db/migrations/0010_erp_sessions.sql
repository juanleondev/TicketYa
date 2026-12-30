CREATE TABLE `erp_session` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`user_id` text NOT NULL,
	`session_id` text NOT NULL,
	`code_hash` text NOT NULL,
	`code_expires_at` integer NOT NULL,
	`token_hash` text,
	`revoked_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`tenant_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `erp_session_code_idx` ON `erp_session` (`code_hash`);--> statement-breakpoint
CREATE UNIQUE INDEX `erp_session_token_idx` ON `erp_session` (`token_hash`);--> statement-breakpoint
ALTER TABLE `tenant_settings` ADD `erp_enabled_at` integer;