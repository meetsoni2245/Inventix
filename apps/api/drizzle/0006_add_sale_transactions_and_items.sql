CREATE TABLE IF NOT EXISTS `sale_transactions` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`total_price_in_cents` integer NOT NULL,
	`sold_at` text DEFAULT (CURRENT_TIMESTAMP) NOT NULL,
	`created_at` text DEFAULT (CURRENT_TIMESTAMP) NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `sale_transactions_org_created_idx` ON `sale_transactions` (`organization_id`,`created_at`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `sale_items` (
	`id` text PRIMARY KEY NOT NULL,
	`transaction_id` text NOT NULL,
	`product_id` text NOT NULL,
	`quantity` integer NOT NULL,
	`unit_price_in_cents` integer NOT NULL,
	`total_price_in_cents` integer NOT NULL,
	FOREIGN KEY (`transaction_id`) REFERENCES `sale_transactions`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`product_id`) REFERENCES `products`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `sale_items_transaction_id_idx` ON `sale_items` (`transaction_id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `sale_items_product_id_idx` ON `sale_items` (`product_id`);
