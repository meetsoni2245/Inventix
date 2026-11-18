CREATE TABLE "sale_idempotency_keys" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid () NOT NULL,
	"organization_id" uuid NOT NULL,
	"idempotency_key" varchar(128) NOT NULL,
	"request_hash" varchar(64) NOT NULL,
	"transaction_id" uuid,
	"created_at" timestamp DEFAULT CURRENT_TIMESTAMP NOT NULL,
	CONSTRAINT "sale_idempotency_key_nonempty" CHECK (
		length (trim("sale_idempotency_keys"."idempotency_key")) > 0
	)
);

--> statement-breakpoint
ALTER TABLE "sale_idempotency_keys" ADD CONSTRAINT "sale_idempotency_keys_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations" ("id") ON DELETE cascade ON UPDATE no action;

--> statement-breakpoint
ALTER TABLE "sale_idempotency_keys" ADD CONSTRAINT "sale_idempotency_org_transaction_fk" FOREIGN KEY ("organization_id", "transaction_id") REFERENCES "public"."sale_transactions" ("organization_id", "id") ON DELETE restrict ON UPDATE no action;

--> statement-breakpoint
CREATE UNIQUE INDEX "sale_idempotency_org_key_unique" ON "sale_idempotency_keys" USING btree ("organization_id", "idempotency_key");