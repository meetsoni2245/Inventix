CREATE TABLE "users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" varchar(255) NOT NULL,
	"email" varchar(255) NOT NULL,
	"password_hash" varchar(255) NOT NULL,
	"role" varchar(50) DEFAULT 'user' NOT NULL,
	"is_active" boolean DEFAULT false NOT NULL,
	"created_at" timestamp DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"updated_at" timestamp DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
CREATE TABLE "organizations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" varchar(255) NOT NULL,
	"status" varchar(20) DEFAULT 'active' NOT NULL,
	"default_currency_code" varchar(3) DEFAULT 'INR' NOT NULL,
	"created_at" timestamp DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"updated_at" timestamp DEFAULT CURRENT_TIMESTAMP NOT NULL,
	CONSTRAINT "organizations_status_check" CHECK ("organizations"."status" IN ('active','suspended')),
	CONSTRAINT "organizations_default_currency_check" CHECK ("organizations"."default_currency_code" = 'INR')
);
--> statement-breakpoint
CREATE TABLE "organization_memberships" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"role" varchar(20) NOT NULL,
	"status" varchar(20) DEFAULT 'active' NOT NULL,
	"created_at" timestamp DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"updated_at" timestamp DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"ended_at" timestamp,
	CONSTRAINT "organization_memberships_role_check" CHECK ("organization_memberships"."role" IN ('Owner','Manager','Staff')),
	CONSTRAINT "organization_memberships_status_check" CHECK (("organization_memberships"."status" = 'active' AND "organization_memberships"."ended_at" IS NULL) OR ("organization_memberships"."status" = 'removed' AND "organization_memberships"."ended_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "locations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"name" varchar(255) NOT NULL,
	"kind" varchar(20) NOT NULL,
	"created_at" timestamp DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"updated_at" timestamp DEFAULT CURRENT_TIMESTAMP NOT NULL,
	CONSTRAINT "locations_kind_check" CHECK ("locations"."kind" IN ('branch','warehouse'))
);
--> statement-breakpoint
CREATE TABLE "organization_audit_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"actor_user_id" uuid NOT NULL,
	"target_membership_id" uuid,
	"action" varchar(100) NOT NULL,
	"outcome" varchar(100) NOT NULL,
	"reason" text,
	"created_at" timestamp DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
CREATE TABLE "products" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"name" varchar(255) NOT NULL,
	"sku" varchar(100) NOT NULL,
	"description" text,
	"category" varchar(100),
	"barcode" varchar(100),
	"unit_price_in_minor_units" integer NOT NULL,
	"created_at" timestamp DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"updated_at" timestamp DEFAULT CURRENT_TIMESTAMP NOT NULL,
	CONSTRAINT "products_unit_price_nonnegative" CHECK ("products"."unit_price_in_minor_units" >= 0)
);
--> statement-breakpoint
CREATE TABLE "inventory" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"location_id" uuid,
	"quantity" integer DEFAULT 0 NOT NULL,
	"reserved_quantity" integer DEFAULT 0 NOT NULL,
	"reorder_level" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"updated_at" timestamp DEFAULT CURRENT_TIMESTAMP NOT NULL,
	CONSTRAINT "inventory_quantity_nonnegative" CHECK ("inventory"."quantity" >= 0),
	CONSTRAINT "inventory_reserved_nonnegative" CHECK ("inventory"."reserved_quantity" >= 0),
	CONSTRAINT "inventory_reserved_le_quantity" CHECK ("inventory"."reserved_quantity" <= "inventory"."quantity")
);
--> statement-breakpoint
CREATE TABLE "suppliers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"name" varchar(255) NOT NULL,
	"email" varchar(255),
	"phone" varchar(50),
	"address" text,
	"created_at" timestamp DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"updated_at" timestamp DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
CREATE TABLE "purchase_orders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"supplier_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"po_number" varchar(100) NOT NULL,
	"currency_code" varchar(3) DEFAULT 'INR' NOT NULL,
	"subtotal_in_minor_units" integer DEFAULT 0 NOT NULL,
	"quantity" integer NOT NULL,
	"unit_price_in_minor_units" integer NOT NULL,
	"total_price_in_minor_units" integer NOT NULL,
	"status" varchar(30) DEFAULT 'draft' NOT NULL,
	"ordered_at" timestamp DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"expected_at" timestamp,
	"created_at" timestamp DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"updated_at" timestamp DEFAULT CURRENT_TIMESTAMP NOT NULL,
	CONSTRAINT "purchase_orders_currency_check" CHECK ("purchase_orders"."currency_code" = 'INR'),
	CONSTRAINT "purchase_orders_status_check" CHECK ("purchase_orders"."status" IN ('draft', 'pending', 'partially_received', 'received', 'cancelled')),
	CONSTRAINT "purchase_orders_subtotal_nonnegative" CHECK ("purchase_orders"."subtotal_in_minor_units" >= 0),
	CONSTRAINT "purchase_orders_quantity_positive" CHECK ("purchase_orders"."quantity" > 0),
	CONSTRAINT "purchase_orders_unit_price_nonnegative" CHECK ("purchase_orders"."unit_price_in_minor_units" >= 0),
	CONSTRAINT "purchase_orders_total_price_nonnegative" CHECK ("purchase_orders"."total_price_in_minor_units" >= 0)
);
--> statement-breakpoint
CREATE TABLE "purchase_order_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"purchase_order_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"ordered_quantity" integer NOT NULL,
	"received_quantity" integer DEFAULT 0 NOT NULL,
	"accepted_quantity" integer DEFAULT 0 NOT NULL,
	"rejected_quantity" integer DEFAULT 0 NOT NULL,
	"unit_price_in_minor_units" integer NOT NULL,
	"total_price_in_minor_units" integer NOT NULL,
	"created_at" timestamp DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"updated_at" timestamp DEFAULT CURRENT_TIMESTAMP NOT NULL,
	CONSTRAINT "purchase_order_items_ordered_quantity_check" CHECK ("purchase_order_items"."ordered_quantity" > 0),
	CONSTRAINT "purchase_order_items_received_quantity_check" CHECK ("purchase_order_items"."received_quantity" >= 0 AND "purchase_order_items"."received_quantity" <= "purchase_order_items"."ordered_quantity"),
	CONSTRAINT "purchase_order_items_accepted_quantity_check" CHECK ("purchase_order_items"."accepted_quantity" >= 0),
	CONSTRAINT "purchase_order_items_rejected_quantity_check" CHECK ("purchase_order_items"."rejected_quantity" >= 0),
	CONSTRAINT "purchase_order_items_quantity_check" CHECK ("purchase_order_items"."accepted_quantity"::bigint + "purchase_order_items"."rejected_quantity"::bigint = "purchase_order_items"."received_quantity"::bigint),
	CONSTRAINT "purchase_order_items_unit_price_check" CHECK ("purchase_order_items"."unit_price_in_minor_units" >= 0),
	CONSTRAINT "purchase_order_items_total_price_check" CHECK ("purchase_order_items"."total_price_in_minor_units"::bigint = "purchase_order_items"."ordered_quantity"::bigint * "purchase_order_items"."unit_price_in_minor_units"::bigint)
);
--> statement-breakpoint
CREATE TABLE "purchase_order_receipts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"purchase_order_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"received_at" timestamp DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"received_by_user_id" uuid NOT NULL,
	"delivery_number" integer NOT NULL,
	"total_received_quantity" integer NOT NULL,
	"accepted_quantity" integer NOT NULL,
	"rejected_quantity" integer NOT NULL,
	CONSTRAINT "receipt_quantity_sum" CHECK ("purchase_order_receipts"."accepted_quantity"::bigint + "purchase_order_receipts"."rejected_quantity"::bigint = "purchase_order_receipts"."total_received_quantity"::bigint),
	CONSTRAINT "receipt_quantities_nonnegative" CHECK ("purchase_order_receipts"."total_received_quantity" >= 0 AND "purchase_order_receipts"."accepted_quantity" >= 0 AND "purchase_order_receipts"."rejected_quantity" >= 0)
);
--> statement-breakpoint
CREATE TABLE "purchase_order_receipt_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"receipt_id" uuid NOT NULL,
	"purchase_order_item_id" uuid NOT NULL,
	"received_quantity" integer NOT NULL,
	"accepted_quantity" integer NOT NULL,
	"rejected_quantity" integer NOT NULL,
	"unit_price_in_minor_units" integer NOT NULL,
	CONSTRAINT "purchase_order_receipt_items_received_quantity_check" CHECK ("purchase_order_receipt_items"."received_quantity" >= 0),
	CONSTRAINT "purchase_order_receipt_items_accepted_quantity_check" CHECK ("purchase_order_receipt_items"."accepted_quantity" >= 0),
	CONSTRAINT "purchase_order_receipt_items_rejected_quantity_check" CHECK ("purchase_order_receipt_items"."rejected_quantity" >= 0),
	CONSTRAINT "purchase_order_receipt_items_quantity_check" CHECK ("purchase_order_receipt_items"."accepted_quantity"::bigint + "purchase_order_receipt_items"."rejected_quantity"::bigint = "purchase_order_receipt_items"."received_quantity"::bigint),
	CONSTRAINT "purchase_order_receipt_items_unit_price_check" CHECK ("purchase_order_receipt_items"."unit_price_in_minor_units" >= 0)
);
--> statement-breakpoint
CREATE TABLE "sale_transactions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"currency_code" varchar(3) DEFAULT 'INR' NOT NULL,
	"total_price_in_minor_units" integer NOT NULL,
	"sold_at" timestamp DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"created_at" timestamp DEFAULT CURRENT_TIMESTAMP NOT NULL,
	CONSTRAINT "sale_transactions_currency_check" CHECK ("sale_transactions"."currency_code" = 'INR'),
	CONSTRAINT "sale_transactions_total_price_nonnegative" CHECK ("sale_transactions"."total_price_in_minor_units" >= 0)
);
--> statement-breakpoint
CREATE TABLE "sale_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"transaction_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"quantity" integer NOT NULL,
	"unit_price_in_minor_units" integer NOT NULL,
	"total_price_in_minor_units" integer NOT NULL,
	CONSTRAINT "sale_items_quantity_positive" CHECK ("sale_items"."quantity" > 0),
	CONSTRAINT "sale_items_unit_price_nonnegative" CHECK ("sale_items"."unit_price_in_minor_units" >= 0),
	CONSTRAINT "sale_items_total_price_check" CHECK ("sale_items"."total_price_in_minor_units"::bigint = "sale_items"."quantity"::bigint * "sale_items"."unit_price_in_minor_units"::bigint)
);
--> statement-breakpoint
CREATE TABLE "returns" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"quantity" integer NOT NULL,
	"reason" text,
	"status" varchar(20) DEFAULT 'pending' NOT NULL,
	"returned_at" timestamp DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"created_at" timestamp DEFAULT CURRENT_TIMESTAMP NOT NULL,
	CONSTRAINT "returns_status_check" CHECK ("returns"."status" IN ('pending', 'approved', 'rejected', 'received')),
	CONSTRAINT "returns_quantity_positive" CHECK ("returns"."quantity" > 0)
);
--> statement-breakpoint
CREATE TABLE "stock_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"event_type" varchar(50) NOT NULL,
	"quantity" integer NOT NULL,
	"reason" text,
	"created_at" timestamp DEFAULT CURRENT_TIMESTAMP NOT NULL,
	CONSTRAINT "stock_events_type_check" CHECK ("stock_events"."event_type" IN ('STOCK_IN', 'STOCK_OUT','SALE', 'RETURN')),
	CONSTRAINT "stock_events_quantity_positive" CHECK ("stock_events"."quantity" > 0)
);
--> statement-breakpoint
CREATE TABLE "forecasts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"forecast_date" timestamp NOT NULL,
	"predicted_quantity" integer NOT NULL,
	"model_name" varchar(100) NOT NULL,
	"confidence" numeric,
	"created_at" timestamp DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
CREATE TABLE "replenishments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"recommended_quantity" integer NOT NULL,
	"reason" text,
	"status" varchar(20) DEFAULT 'pending' NOT NULL,
	"created_at" timestamp DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"updated_at" timestamp DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "organization_memberships_org_id_unique" ON "organization_memberships" USING btree ("organization_id","id");
--> statement-breakpoint
CREATE UNIQUE INDEX "users_email_unique" ON "users" USING btree ("email");
--> statement-breakpoint
CREATE INDEX "locations_organization_id_idx" ON "locations" USING btree ("organization_id");
CREATE UNIQUE INDEX "locations_org_id_unique"
ON "locations" USING btree ("organization_id", "id");
--> statement-breakpoint
CREATE INDEX "organization_audit_events_org_created_idx" ON "organization_audit_events" USING btree ("organization_id","created_at");
--> statement-breakpoint
CREATE UNIQUE INDEX "organization_memberships_active_unique" ON "organization_memberships" USING btree ("organization_id","user_id") WHERE "organization_memberships"."status" = 'active';
--> statement-breakpoint
CREATE INDEX "organization_memberships_user_status_idx" ON "organization_memberships" USING btree ("user_id","status");
--> statement-breakpoint
CREATE INDEX "products_organization_id_idx" ON "products" USING btree ("organization_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "products_sku_org_unique" ON "products" USING btree ("organization_id","sku");
--> statement-breakpoint
CREATE UNIQUE INDEX "products_barcode_org_unique" ON "products" USING btree ("organization_id","barcode");
--> statement-breakpoint
CREATE UNIQUE INDEX "products_org_id_unique" ON "products" USING btree ("organization_id","id");
--> statement-breakpoint
CREATE UNIQUE INDEX "inventory_org_product_unique" ON "inventory" USING btree ("organization_id","product_id");
--> statement-breakpoint
CREATE INDEX "suppliers_organization_id_idx" ON "suppliers" USING btree ("organization_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "suppliers_org_id_unique" ON "suppliers" USING btree ("organization_id","id");
--> statement-breakpoint
CREATE INDEX "purchase_orders_organization_id_idx" ON "purchase_orders" USING btree ("organization_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "purchase_orders_org_po_number_unique" ON "purchase_orders" USING btree ("organization_id","po_number");
--> statement-breakpoint
CREATE UNIQUE INDEX "purchase_orders_org_id_unique" ON "purchase_orders" USING btree ("organization_id","id");
--> statement-breakpoint
CREATE UNIQUE INDEX "po_items_org_id_unique" ON "purchase_order_items" USING btree ("organization_id","id");
--> statement-breakpoint
CREATE UNIQUE INDEX "po_receipts_org_id_unique" ON "purchase_order_receipts" USING btree ("organization_id","id");
--> statement-breakpoint
CREATE UNIQUE INDEX "po_receipt_unique" ON "purchase_order_receipts" USING btree ("purchase_order_id","delivery_number");
--> statement-breakpoint
CREATE INDEX "sale_transactions_org_created_idx" ON "sale_transactions" USING btree ("organization_id","created_at");
--> statement-breakpoint
CREATE UNIQUE INDEX "sale_transactions_org_id_unique" ON "sale_transactions" USING btree ("organization_id","id");
--> statement-breakpoint
CREATE INDEX "sale_items_transaction_id_idx" ON "sale_items" USING btree ("transaction_id");
--> statement-breakpoint
CREATE INDEX "sale_items_product_id_idx" ON "sale_items" USING btree ("product_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "sale_items_org_prod_id_unique" ON "sale_items" USING btree ("organization_id","product_id","id");
--> statement-breakpoint
CREATE INDEX "returns_organization_id_idx" ON "returns" USING btree ("organization_id");
--> statement-breakpoint
CREATE INDEX "returns_product_id_idx" ON "returns" USING btree ("product_id");
--> statement-breakpoint
CREATE INDEX "stock_events_org_product_idx" ON "stock_events" USING btree ("organization_id","product_id");
--> statement-breakpoint
CREATE INDEX "forecasts_org_product_idx" ON "forecasts" USING btree ("organization_id","product_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "replenishments_org_prod_pending_unique" ON "replenishments" USING btree ("organization_id","product_id") WHERE "replenishments"."status" = 'pending';
--> statement-breakpoint
CREATE INDEX "replenishments_org_product_idx" ON "replenishments" USING btree ("organization_id","product_id");
--> statement-breakpoint
ALTER TABLE "organization_memberships" ADD CONSTRAINT "organization_memberships_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "organization_memberships" ADD CONSTRAINT "organization_memberships_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "locations" ADD CONSTRAINT "locations_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "organization_audit_events" ADD CONSTRAINT "organization_audit_events_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "organization_audit_events" ADD CONSTRAINT "organization_audit_events_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "organization_audit_events" ADD CONSTRAINT "organization_audit_events_org_membership_fk" FOREIGN KEY ("organization_id", "target_membership_id") REFERENCES "public"."organization_memberships"("organization_id", "id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "inventory" ADD CONSTRAINT "inventory_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "inventory" ADD CONSTRAINT "inventory_org_product_fk" FOREIGN KEY ("organization_id", "product_id") REFERENCES "public"."products"("organization_id", "id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "inventory" ADD CONSTRAINT "inventory_org_location_fk" FOREIGN KEY ("organization_id", "location_id") REFERENCES "public"."locations"("organization_id", "id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "suppliers" ADD CONSTRAINT "suppliers_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_org_supplier_fk" FOREIGN KEY ("organization_id", "supplier_id") REFERENCES "public"."suppliers"("organization_id", "id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_org_product_fk" FOREIGN KEY ("organization_id", "product_id") REFERENCES "public"."products"("organization_id", "id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "purchase_order_items" ADD CONSTRAINT "purchase_order_items_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "purchase_order_items" ADD CONSTRAINT "po_items_org_po_fk" FOREIGN KEY ("organization_id", "purchase_order_id") REFERENCES "public"."purchase_orders"("organization_id", "id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "purchase_order_items" ADD CONSTRAINT "po_items_org_product_fk" FOREIGN KEY ("organization_id", "product_id") REFERENCES "public"."products"("organization_id", "id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "purchase_order_receipts" ADD CONSTRAINT "purchase_order_receipts_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "purchase_order_receipts" ADD CONSTRAINT "purchase_order_receipts_received_by_user_id_users_id_fk" FOREIGN KEY ("received_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "purchase_order_receipts" ADD CONSTRAINT "po_receipts_org_po_fk" FOREIGN KEY ("organization_id", "purchase_order_id") REFERENCES "public"."purchase_orders"("organization_id", "id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "purchase_order_receipts" ADD CONSTRAINT "po_receipts_org_location_fk" FOREIGN KEY ("organization_id", "location_id") REFERENCES "public"."locations"("organization_id", "id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "purchase_order_receipt_items" ADD CONSTRAINT "purchase_order_receipt_items_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "purchase_order_receipt_items" ADD CONSTRAINT "po_receipt_items_org_receipt_fk" FOREIGN KEY ("organization_id", "receipt_id") REFERENCES "public"."purchase_order_receipts"("organization_id", "id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "purchase_order_receipt_items" ADD CONSTRAINT "po_receipt_items_org_item_fk" FOREIGN KEY ("organization_id", "purchase_order_item_id") REFERENCES "public"."purchase_order_items"("organization_id", "id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "sale_transactions" ADD CONSTRAINT "sale_transactions_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "sale_items" ADD CONSTRAINT "sale_items_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "sale_items" ADD CONSTRAINT "sale_items_org_tx_fk" FOREIGN KEY ("organization_id", "transaction_id") REFERENCES "public"."sale_transactions"("organization_id", "id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "sale_items" ADD CONSTRAINT "sale_items_org_product_fk" FOREIGN KEY ("organization_id", "product_id") REFERENCES "public"."products"("organization_id", "id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "returns" ADD CONSTRAINT "returns_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "returns" ADD CONSTRAINT "returns_org_product_fk" FOREIGN KEY ("organization_id", "product_id") REFERENCES "public"."products"("organization_id", "id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "stock_events" ADD CONSTRAINT "stock_events_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "stock_events" ADD CONSTRAINT "stock_events_org_product_fk" FOREIGN KEY ("organization_id", "product_id") REFERENCES "public"."products"("organization_id", "id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "forecasts" ADD CONSTRAINT "forecasts_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "forecasts" ADD CONSTRAINT "forecasts_org_product_fk" FOREIGN KEY ("organization_id", "product_id") REFERENCES "public"."products"("organization_id", "id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "replenishments" ADD CONSTRAINT "replenishments_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "replenishments" ADD CONSTRAINT "replenishments_org_product_fk" FOREIGN KEY ("organization_id", "product_id") REFERENCES "public"."products"("organization_id", "id") ON DELETE restrict ON UPDATE no action;
