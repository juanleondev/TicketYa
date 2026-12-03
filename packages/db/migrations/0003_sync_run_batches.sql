CREATE TABLE `sync_run_batch` (
	`tenant_id` text NOT NULL,
	`run_id` text NOT NULL,
	`batch_index` integer NOT NULL,
	`received` integer DEFAULT 0 NOT NULL,
	`upserted` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`tenant_id`, `run_id`, `batch_index`),
	FOREIGN KEY (`run_id`) REFERENCES `sync_run`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
ALTER TABLE `sync_run` ADD `batches` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `sync_run` ADD `expected_batches` integer;