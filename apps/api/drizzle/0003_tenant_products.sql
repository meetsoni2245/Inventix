ALTER TABLE `products` ADD `organization_id` text REFERENCES organizations(id);--> statement-breakpoint
CREATE INDEX `products_organization_id_idx` ON `products` (`organization_id`);