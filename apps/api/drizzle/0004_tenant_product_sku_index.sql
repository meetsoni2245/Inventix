DROP INDEX `products_sku_unique`;--> statement-breakpoint
CREATE UNIQUE INDEX `products_sku_org_unique` ON `products` (`organization_id`,`sku`);