import { sql } from 'drizzle-orm';
import {
  check,
  index,
  integer,
  real,
  sqliteTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';

export const users = sqliteTable('users', {
  id: text('id')
    .primaryKey()
    .$defaultFn(() => crypto.randomUUID()),
  name: text('name').notNull(),
  email: text('email').notNull().unique(),
  passwordHash: text('password_hash').notNull(),
  role: text('role').notNull().default('user'),
  isActive: integer('is_active').notNull().default(0),
  createdAt: text('created_at')
    .notNull()
    .default(sql`(CURRENT_TIMESTAMP)`),
  updatedAt: text('updated_at')
    .notNull()
    .default(sql`(CURRENT_TIMESTAMP)`),
});

export type User = typeof users.$inferSelect;
export type NewUser = typeof users.$inferInsert;

export const ORGANIZATION_STATUSES = ['active', 'suspended'] as const;
export type OrganizationStatus = (typeof ORGANIZATION_STATUSES)[number];

export const organizations = sqliteTable(
  'organizations',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    name: text('name').notNull(),
    status: text('status').$type<OrganizationStatus>().notNull().default('active'),
    createdAt: text('created_at')
      .notNull()
      .default(sql`(CURRENT_TIMESTAMP)`),
    updatedAt: text('updated_at')
      .notNull()
      .default(sql`(CURRENT_TIMESTAMP)`),
  },
  (table) => [check('organizations_status_check', sql`${table.status} IN ('active', 'suspended')`)]
);

export type Organization = typeof organizations.$inferSelect;
export type NewOrganization = typeof organizations.$inferInsert;

export const ORGANIZATION_MEMBERSHIP_ROLES = ['Owner', 'Manager', 'Staff'] as const;
export type OrganizationMembershipRole = (typeof ORGANIZATION_MEMBERSHIP_ROLES)[number];
export const ORGANIZATION_MEMBERSHIP_STATUSES = ['active', 'removed'] as const;
export type OrganizationMembershipStatus = (typeof ORGANIZATION_MEMBERSHIP_STATUSES)[number];

export const organizationMemberships = sqliteTable(
  'organization_memberships',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organizations.id),
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    role: text('role').$type<OrganizationMembershipRole>().notNull(),
    status: text('status').$type<OrganizationMembershipStatus>().notNull().default('active'),
    createdAt: text('created_at')
      .notNull()
      .default(sql`(CURRENT_TIMESTAMP)`),
    updatedAt: text('updated_at')
      .notNull()
      .default(sql`(CURRENT_TIMESTAMP)`),
    endedAt: text('ended_at'),
  },
  (table) => [
    check(
      'organization_memberships_role_check',
      sql`${table.role} IN ('Owner', 'Manager', 'Staff')`
    ),
    check(
      'organization_memberships_status_check',
      sql`(${table.status} = 'active' AND ${table.endedAt} IS NULL) OR (${table.status} = 'removed' AND ${table.endedAt} IS NOT NULL)`
    ),
    uniqueIndex('organization_memberships_active_unique')
      .on(table.organizationId, table.userId)
      .where(sql`${table.status} = 'active'`),
    index('organization_memberships_user_status_idx').on(table.userId, table.status),
  ]
);

export type OrganizationMembership = typeof organizationMemberships.$inferSelect;
export type NewOrganizationMembership = typeof organizationMemberships.$inferInsert;

export const LOCATION_KINDS = ['branch', 'warehouse'] as const;
export type LocationKind = (typeof LOCATION_KINDS)[number];

export const locations = sqliteTable(
  'locations',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organizations.id),
    name: text('name').notNull(),
    kind: text('kind').$type<LocationKind>().notNull(),
    createdAt: text('created_at')
      .notNull()
      .default(sql`(CURRENT_TIMESTAMP)`),
    updatedAt: text('updated_at')
      .notNull()
      .default(sql`(CURRENT_TIMESTAMP)`),
  },
  (table) => [
    check('locations_kind_check', sql`${table.kind} IN ('branch', 'warehouse')`),
    index('locations_organization_id_idx').on(table.organizationId),
  ]
);

export type Location = typeof locations.$inferSelect;
export type NewLocation = typeof locations.$inferInsert;

export const organizationAuditEvents = sqliteTable(
  'organization_audit_events',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organizations.id),
    actorUserId: text('actor_user_id')
      .notNull()
      .references(() => users.id),
    targetMembershipId: text('target_membership_id').references(() => organizationMemberships.id),
    action: text('action').notNull(),
    outcome: text('outcome').notNull(),
    reason: text('reason'),
    createdAt: text('created_at')
      .notNull()
      .default(sql`(CURRENT_TIMESTAMP)`),
  },
  (table) => [
    index('organization_audit_events_org_created_idx').on(table.organizationId, table.createdAt),
  ]
);

export type OrganizationAuditEvent = typeof organizationAuditEvents.$inferSelect;
export type NewOrganizationAuditEvent = typeof organizationAuditEvents.$inferInsert;

export const products = sqliteTable(
  'products',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    organizationId: text('organization_id').references(() => organizations.id),
    name: text('name').notNull(),
    sku: text('sku').notNull(),
    description: text('description'),
    category: text('category'),
    barcode: text('barcode'),
    unitPriceInCents: integer('unit_price_in_cents').notNull(),
    createdAt: text('created_at')
      .notNull()
      .default(sql`(CURRENT_TIMESTAMP)`),
    updatedAt: text('updated_at')
      .notNull()
      .default(sql`(CURRENT_TIMESTAMP)`),
  },
  (table) => [
    index('products_organization_id_idx').on(table.organizationId),
    uniqueIndex('products_sku_org_unique').on(table.organizationId, table.sku),
    // Global barcode uniqueness (unique across all organizations)
    uniqueIndex('products_barcode_unique').on(table.barcode),
  ]
);

export type Product = typeof products.$inferSelect;
export type NewProduct = typeof products.$inferInsert;

export const inventory = sqliteTable('inventory', {
  id: text('id')
    .primaryKey()
    .$defaultFn(() => crypto.randomUUID()),
  productId: text('product_id')
    .notNull()
    .unique()
    .references(() => products.id),
  quantity: integer('quantity').notNull().default(0),
  reservedQuantity: integer('reserved_quantity').notNull().default(0),
  reorderLevel: integer('reorder_level').notNull().default(0),
  createdAt: text('created_at')
    .notNull()
    .default(sql`(CURRENT_TIMESTAMP)`),
  updatedAt: text('updated_at')
    .notNull()
    .default(sql`(CURRENT_TIMESTAMP)`),
});

export type Inventory = typeof inventory.$inferSelect;
export type NewInventory = typeof inventory.$inferInsert;

export const sales = sqliteTable('sales', {
  id: text('id')
    .primaryKey()
    .$defaultFn(() => crypto.randomUUID()),
  productId: text('product_id')
    .notNull()
    .references(() => products.id),
  quantity: integer('quantity').notNull(),
  unitPriceInCents: integer('unit_price_in_cents').notNull(),
  totalPriceInCents: integer('total_price_in_cents').notNull(),
  soldAt: text('sold_at')
    .notNull()
    .default(sql`(CURRENT_TIMESTAMP)`),
  createdAt: text('created_at')
    .notNull()
    .default(sql`(CURRENT_TIMESTAMP)`),
});

export type Sale = typeof sales.$inferSelect;
export type NewSale = typeof sales.$inferInsert;

export const stockEvents = sqliteTable('stock_events', {
  id: text('id')
    .primaryKey()
    .$defaultFn(() => crypto.randomUUID()),
  productId: text('product_id')
    .notNull()
    .references(() => products.id),
  eventType: text('event_type').notNull(),
  quantity: integer('quantity').notNull(),
  reason: text('reason'),
  createdAt: text('created_at')
    .notNull()
    .default(sql`(CURRENT_TIMESTAMP)`),
});

export type StockEvent = typeof stockEvents.$inferSelect;
export type NewStockEvent = typeof stockEvents.$inferInsert;

export const suppliers = sqliteTable('suppliers', {
  id: text('id')
    .primaryKey()
    .$defaultFn(() => crypto.randomUUID()),
  organizationId: text('organization_id').references(() => organizations.id),
  name: text('name').notNull(),
  email: text('email'),
  phone: text('phone'),
  address: text('address'),
  createdAt: text('created_at')
    .notNull()
    .default(sql`(CURRENT_TIMESTAMP)`),
  updatedAt: text('updated_at')
    .notNull()
    .default(sql`(CURRENT_TIMESTAMP)`),
}, (table) => [index('suppliers_organization_id_idx').on(table.organizationId)]);

export type Supplier = typeof suppliers.$inferSelect;
export type NewSupplier = typeof suppliers.$inferInsert;

export const purchaseOrders = sqliteTable('purchase_orders', {
  id: text('id')
    .primaryKey()
    .$defaultFn(() => crypto.randomUUID()),
  supplierId: text('supplier_id')
    .notNull()
    .references(() => suppliers.id),
  productId: text('product_id')
    .notNull()
    .references(() => products.id),
  quantity: integer('quantity').notNull(),
  unitPriceInCents: integer('unit_price_in_cents').notNull(),
  totalPriceInCents: integer('total_price_in_cents').notNull(),
  status: text('status').notNull().default('pending'),
  orderedAt: text('ordered_at')
    .notNull()
    .default(sql`(CURRENT_TIMESTAMP)`),
  expectedAt: text('expected_at'),
  createdAt: text('created_at')
    .notNull()
    .default(sql`(CURRENT_TIMESTAMP)`),
  updatedAt: text('updated_at')
    .notNull()
    .default(sql`(CURRENT_TIMESTAMP)`),
});

export type PurchaseOrder = typeof purchaseOrders.$inferSelect;
export type NewPurchaseOrder = typeof purchaseOrders.$inferInsert;

export const returns = sqliteTable('returns', {
  id: text('id')
    .primaryKey()
    .$defaultFn(() => crypto.randomUUID()),
  productId: text('product_id')
    .notNull()
    .references(() => products.id),
  quantity: integer('quantity').notNull(),
  reason: text('reason'),
  status: text('status').notNull().default('pending'),
  returnedAt: text('returned_at')
    .notNull()
    .default(sql`(CURRENT_TIMESTAMP)`),
  createdAt: text('created_at')
    .notNull()
    .default(sql`(CURRENT_TIMESTAMP)`),
});

export type Return = typeof returns.$inferSelect;
export type NewReturn = typeof returns.$inferInsert;

export const forecasts = sqliteTable('forecasts', {
  id: text('id')
    .primaryKey()
    .$defaultFn(() => crypto.randomUUID()),
  productId: text('product_id')
    .notNull()
    .references(() => products.id),
  forecastDate: text('forecast_date').notNull(),
  predictedQuantity: integer('predicted_quantity').notNull(),
  modelName: text('model_name').notNull(),
  confidence: real('confidence'),
  createdAt: text('created_at')
    .notNull()
    .default(sql`(CURRENT_TIMESTAMP)`),
});

export type Forecast = typeof forecasts.$inferSelect;
export type NewForecast = typeof forecasts.$inferInsert;

export const replenishments = sqliteTable('replenishments', {
  id: text('id')
    .primaryKey()
    .$defaultFn(() => crypto.randomUUID()),
  productId: text('product_id')
    .notNull()
    .references(() => products.id),
  recommendedQuantity: integer('recommended_quantity').notNull(),
  reason: text('reason'),
  status: text('status').notNull().default('pending'),
  createdAt: text('created_at')
    .notNull()
    .default(sql`(CURRENT_TIMESTAMP)`),
  updatedAt: text('updated_at')
    .notNull()
    .default(sql`(CURRENT_TIMESTAMP)`),
});

export type Replenishment = typeof replenishments.$inferSelect;
export type NewReplenishment = typeof replenishments.$inferInsert;
