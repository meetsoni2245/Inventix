CREATE TABLE `locations` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`name` text NOT NULL,
	`kind` text NOT NULL,
	`created_at` text DEFAULT (CURRENT_TIMESTAMP) NOT NULL,
	`updated_at` text DEFAULT (CURRENT_TIMESTAMP) NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "locations_kind_check" CHECK("locations"."kind" IN ('branch', 'warehouse'))
);
--> statement-breakpoint
CREATE INDEX `locations_organization_id_idx` ON `locations` (`organization_id`);--> statement-breakpoint
CREATE TABLE `organization_audit_events` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`actor_user_id` text NOT NULL,
	`target_membership_id` text,
	`action` text NOT NULL,
	`outcome` text NOT NULL,
	`reason` text,
	`created_at` text DEFAULT (CURRENT_TIMESTAMP) NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`actor_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`target_membership_id`) REFERENCES `organization_memberships`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `organization_audit_events_org_created_idx` ON `organization_audit_events` (`organization_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `organization_memberships` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`user_id` text NOT NULL,
	`role` text NOT NULL,
	`status` text DEFAULT 'active' NOT NULL,
	`created_at` text DEFAULT (CURRENT_TIMESTAMP) NOT NULL,
	`updated_at` text DEFAULT (CURRENT_TIMESTAMP) NOT NULL,
	`ended_at` text,
	FOREIGN KEY (`organization_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "organization_memberships_role_check" CHECK("organization_memberships"."role" IN ('Owner', 'Manager', 'Staff')),
	CONSTRAINT "organization_memberships_status_check" CHECK(("organization_memberships"."status" = 'active' AND "organization_memberships"."ended_at" IS NULL) OR ("organization_memberships"."status" = 'removed' AND "organization_memberships"."ended_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `organization_memberships_active_unique` ON `organization_memberships` (`organization_id`,`user_id`) WHERE "organization_memberships"."status" = 'active';--> statement-breakpoint
CREATE INDEX `organization_memberships_user_status_idx` ON `organization_memberships` (`user_id`,`status`);--> statement-breakpoint
CREATE TABLE `organizations` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`status` text DEFAULT 'active' NOT NULL,
	`created_at` text DEFAULT (CURRENT_TIMESTAMP) NOT NULL,
	`updated_at` text DEFAULT (CURRENT_TIMESTAMP) NOT NULL,
	CONSTRAINT "organizations_status_check" CHECK("organizations"."status" IN ('active', 'suspended'))
);
	--> statement-breakpoint
	CREATE TRIGGER `organization_memberships_no_reactivation`
	BEFORE UPDATE OF `status` ON `organization_memberships`
	WHEN OLD.`status` = 'removed' AND NEW.`status` = 'active'
	BEGIN
		SELECT RAISE(ABORT, 'removed memberships cannot be reactivated');
	END;
