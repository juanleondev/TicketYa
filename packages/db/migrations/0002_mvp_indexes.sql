CREATE INDEX `member_org_user_idx` ON `member` (`organization_id`,`user_id`);--> statement-breakpoint
CREATE INDEX `product_embedding_idx` ON `product` (`tenant_id`,`embedding_status`);--> statement-breakpoint
CREATE INDEX `export_batch_tenant_idx` ON `export_batch` (`tenant_id`,`created_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `register_device_token_idx` ON `register` (`device_token_hash`);