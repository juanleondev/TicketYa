ALTER TABLE `domain_event` ADD `confirmed_at` integer;--> statement-breakpoint
ALTER TABLE `domain_event` ADD `delivery_hold` text;--> statement-breakpoint
ALTER TABLE `domain_event` ADD `delivery_attempts` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `domain_event` ADD `next_delivery_at` integer;--> statement-breakpoint
ALTER TABLE `domain_event` ADD `delivery_error` text;--> statement-breakpoint
CREATE INDEX `domain_event_delivery_idx` ON `domain_event` (`tenant_id`,`type`,`next_delivery_at`) WHERE "domain_event"."confirmed_at" is null and "domain_event"."delivery_hold" is null;--> statement-breakpoint
CREATE INDEX `domain_event_aggregate_idx` ON `domain_event` (`tenant_id`,`aggregate_id`);