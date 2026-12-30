ALTER TABLE `store` ADD `phone` text;--> statement-breakpoint
CREATE UNIQUE INDEX `store_active_name_idx` ON `store` (`tenant_id`,lower("name")) WHERE "store"."deleted_at" is null;--> statement-breakpoint
-- Tickets used to print the business address first; now a store's own address wins. Stores only got
-- theirs as a copy made at onboarding, so clear it where the business has one: tickets keep printing
-- what they print today, also after editing it in Ajustes. The old value stays in the audit log.
INSERT INTO `audit_log` (`id`, `tenant_id`, `action`, `entity`, `entity_id`, `data`, `created_at`)
SELECT lower(hex(randomblob(16))), `store`.`tenant_id`, 'clear_address', 'store', `store`.`id`, json_object('address', `store`.`address`), CAST(unixepoch('subsec') * 1000 AS INTEGER)
FROM `store` INNER JOIN `tenant_settings` ON `tenant_settings`.`tenant_id` = `store`.`tenant_id`
WHERE `store`.`address` IS NOT NULL AND `tenant_settings`.`address` IS NOT NULL;
--> statement-breakpoint
UPDATE `store` SET `address` = NULL
WHERE `address` IS NOT NULL
  AND EXISTS (SELECT 1 FROM `tenant_settings` WHERE `tenant_settings`.`tenant_id` = `store`.`tenant_id` AND `tenant_settings`.`address` IS NOT NULL);
