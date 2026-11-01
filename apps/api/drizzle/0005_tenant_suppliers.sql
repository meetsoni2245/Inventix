ALTER TABLE `suppliers` ADD `organization_id` text REFERENCES organizations(id);--> statement-breakpoint
CREATE INDEX `suppliers_organization_id_idx` ON `suppliers` (`organization_id`);