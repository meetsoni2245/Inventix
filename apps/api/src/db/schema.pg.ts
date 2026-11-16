// PostgreSQL schema for Inventix – Phase 4.2A Schema Implementation
import { sql } from 'drizzle-orm';
import {
  pgTable,
  pgView,
  uuid,
  varchar,
  integer,
  numeric,
  timestamp,
  text,
  boolean,
  uniqueIndex,
  index,
  foreignKey,
  check,
} from 'drizzle-orm/pg-core';

const uuidDefault = () => sql`gen_random_uuid()`;

// -----------------------------------------------------------
// Users
// -----------------------------------------------------------
export const users = pgTable('users', {
  id: uuid('id').primaryKey().default(uuidDefault()),
  name: varchar('name', { length: 255 }).notNull(),
  email: varchar('email', { length: 255 }).notNull().unique(),
  passwordHash: varchar('password_hash', { length: 255 }).notNull(),
  role: varchar('role', { length: 50 }).notNull().default('user'),
  isActive: boolean('is_active').notNull().default(false),
  createdAt: timestamp('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
  updatedAt: timestamp('updated_at').notNull().default(sql`CURRENT_TIMESTAMP`),
});
export type User = typeof users.$inferSelect;
export type NewUser = typeof users.$inferInsert;

// -----------------------------------------------------------
// Organizations
// -----------------------------------------------------------
export const ORGANIZATION_STATUSES = ['active', 'suspended'] as const;
export type OrganizationStatus = (typeof ORGANIZATION_STATUSES)[number];
export const organizations = pgTable(
  'organizations',
  {
    id: uuid('id').primaryKey().default(uuidDefault()),
    name: varchar('name', { length: 255 }).notNull(),
    status: varchar('status', { length: 20 }).notNull().default('active'),
    defaultCurrencyCode: varchar('default_currency_code', { length: 3 }).notNull().default('INR'),
    createdAt: timestamp('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
    updatedAt: timestamp('updated_at').notNull().default(sql`CURRENT_TIMESTAMP`),
  },
  (table) => [
    check('organizations_status_check', sql`${table.status} IN ('active','suspended')`),
    check('organizations_default_currency_check', sql`${table.defaultCurrencyCode} = 'INR'`),
  ]
);
export type Organization = typeof organizations.$inferSelect;
export type NewOrganization = typeof organizations.$inferInsert;

// -----------------------------------------------------------
// Organization Memberships
// -----------------------------------------------------------
export const ORGANIZATION_MEMBERSHIP_ROLES = ['Owner', 'Manager', 'Staff'] as const;
export type OrganizationMembershipRole = (typeof ORGANIZATION_MEMBERSHIP_ROLES)[number];
export const ORGANIZATION_MEMBERSHIP_STATUSES = ['active', 'removed'] as const;
export type OrganizationMembershipStatus = (typeof ORGANIZATION_MEMBERSHIP_STATUSES)[number];

export const organizationMemberships = pgTable(
  'organization_memberships',
  {
    id: uuid('id').primaryKey().default(uuidDefault()),
    organizationId: uuid('organization_id').notNull().references(() => organizations.id),
    userId: uuid('user_id').notNull().references(() => users.id),
    role: varchar('role', { length: 20 }).notNull(),
    status: varchar('status', { length: 20 }).notNull().default('active'),
    createdAt: timestamp('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
    updatedAt: timestamp('updated_at').notNull().default(sql`CURRENT_TIMESTAMP`),
    endedAt: timestamp('ended_at'),
  },
  (table) => [
    check('organization_memberships_role_check', sql`${table.role} IN ('Owner','Manager','Staff')`),
    check(
      'organization_memberships_status_check',
      sql`(${table.status} = 'active' AND ${table.endedAt} IS NULL) OR (${table.status} = 'removed' AND ${table.endedAt} IS NOT NULL)`
    ),
    uniqueIndex('organization_memberships_active_unique')
      .on(table.organizationId, table.userId)
      .where(sql`${table.status} = 'active'`),
    index('organization_memberships_user_status_idx').on(table.userId, table.status),
    uniqueIndex('organization_memberships_org_id_unique')
      .on(table.organizationId, table.id),
  ]
);
export type OrganizationMembership = typeof organizationMemberships.$inferSelect;
export type NewOrganizationMembership = typeof organizationMemberships.$inferInsert;

// -----------------------------------------------------------
// Locations
// -----------------------------------------------------------
export const LOCATION_KINDS = ['branch', 'warehouse'] as const;
export type LocationKind = (typeof LOCATION_KINDS)[number];
export const locations = pgTable(
  'locations',
  {
    id: uuid('id').primaryKey().default(uuidDefault()),
    organizationId: uuid('organization_id').notNull().references(() => organizations.id),
    name: varchar('name', { length: 255 }).notNull(),
    kind: varchar('kind', { length: 20 }).notNull(),
    createdAt: timestamp('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
    updatedAt: timestamp('updated_at').notNull().default(sql`CURRENT_TIMESTAMP`),
  },
  (table) => [
    check('locations_kind_check', sql`${table.kind} IN ('branch','warehouse')`),
    index('locations_organization_id_idx').on(table.organizationId),
    uniqueIndex('locations_org_id_unique').on(table.organizationId, table.id),
  ]
);
export type Location = typeof locations.$inferSelect;
export type NewLocation = typeof locations.$inferInsert;

// -----------------------------------------------------------
// Organization Audit Events
// -----------------------------------------------------------
export const organizationAuditEvents = pgTable(
  'organization_audit_events',
  {
    id: uuid('id').primaryKey().default(uuidDefault()),
    organizationId: uuid('organization_id').notNull().references(() => organizations.id),
    actorUserId: uuid('actor_user_id').notNull().references(() => users.id),
    targetMembershipId: uuid('target_membership_id'),
    action: varchar('action', { length: 100 }).notNull(),
    outcome: varchar('outcome', { length: 100 }).notNull(),
    reason: text('reason'),
    createdAt: timestamp('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
  },
  (table) => [
    index('organization_audit_events_org_created_idx').on(table.organizationId, table.createdAt),
    foreignKey({
      columns: [table.organizationId, table.targetMembershipId],
      foreignColumns: [organizationMemberships.organizationId, organizationMemberships.id],
      name: 'organization_audit_events_org_membership_fk',
    }).onDelete('restrict'),
  ]
);
export type OrganizationAuditEvent = typeof organizationAuditEvents.$inferSelect;
export type NewOrganizationAuditEvent = typeof organizationAuditEvents.$inferInsert;

// -----------------------------------------------------------
// Products
// -----------------------------------------------------------
export const products = pgTable(
  'products',
  {
    id: uuid('id').primaryKey().default(uuidDefault()),
    organizationId: uuid('organization_id').notNull().references(() => organizations.id),
    name: varchar('name', { length: 255 }).notNull(),
    sku: varchar('sku', { length: 100 }).notNull(),
    description: text('description'),
    category: varchar('category', { length: 100 }),
    barcode: varchar('barcode', { length: 100 }),
    unitPriceInMinorUnits: integer('unit_price_in_minor_units').notNull(),
    createdAt: timestamp('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
    updatedAt: timestamp('updated_at').notNull().default(sql`CURRENT_TIMESTAMP`),
  },
  (table) => [
    index('products_organization_id_idx').on(table.organizationId),
    uniqueIndex('products_sku_org_unique').on(table.organizationId, table.sku),
    uniqueIndex('products_barcode_org_unique').on(table.organizationId, table.barcode),
    uniqueIndex('products_org_id_unique').on(table.organizationId, table.id),
    check('products_unit_price_nonnegative', sql`${table.unitPriceInMinorUnits} >= 0`),
  ]
);
export type Product = typeof products.$inferSelect;
export type NewProduct = typeof products.$inferInsert;

// -----------------------------------------------------------
// Inventory
// -----------------------------------------------------------
export const inventory = pgTable(
  'inventory',
  {
    id: uuid('id').primaryKey().default(uuidDefault()),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    productId: uuid('product_id').notNull(),
    locationId: uuid('location_id'),
    quantity: integer('quantity').notNull().default(0),
    reservedQuantity: integer('reserved_quantity').notNull().default(0),
    reorderLevel: integer('reorder_level').notNull().default(0),
    createdAt: timestamp('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
    updatedAt: timestamp('updated_at').notNull().default(sql`CURRENT_TIMESTAMP`),
  },
  (table) => [
    uniqueIndex('inventory_org_product_unique').on(table.organizationId, table.productId),
    foreignKey({
      columns: [table.organizationId, table.productId],
      foreignColumns: [products.organizationId, products.id],
      name: 'inventory_org_product_fk',
    }).onDelete('restrict'),
    foreignKey({
      columns: [table.organizationId, table.locationId],
      foreignColumns: [locations.organizationId, locations.id],
      name: 'inventory_org_location_fk',
    }).onDelete('restrict'),
    check('inventory_quantity_nonnegative', sql`${table.quantity} >= 0`),
    check('inventory_reserved_nonnegative', sql`${table.reservedQuantity} >= 0`),
    check('inventory_reserved_le_quantity', sql`${table.reservedQuantity} <= ${table.quantity}`),
  ]
);
export type Inventory = typeof inventory.$inferSelect;
export type NewInventory = typeof inventory.$inferInsert;

// -----------------------------------------------------------
// Suppliers
// -----------------------------------------------------------
export const suppliers = pgTable(
  'suppliers',
  {
    id: uuid('id').primaryKey().default(uuidDefault()),
    organizationId: uuid('organization_id').notNull().references(() => organizations.id),
    name: varchar('name', { length: 255 }).notNull(),
    email: varchar('email', { length: 255 }),
    phone: varchar('phone', { length: 50 }),
    address: text('address'),
    createdAt: timestamp('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
    updatedAt: timestamp('updated_at').notNull().default(sql`CURRENT_TIMESTAMP`),
  },
  (table) => [
    index('suppliers_organization_id_idx').on(table.organizationId),
    uniqueIndex('suppliers_org_id_unique').on(table.organizationId, table.id),
  ]
);
export type Supplier = typeof suppliers.$inferSelect;
export type NewSupplier = typeof suppliers.$inferInsert;

// -----------------------------------------------------------
// Purchase Orders
// -----------------------------------------------------------
export const purchaseOrders = pgTable(
  'purchase_orders',
  {
    id: uuid('id').primaryKey().default(uuidDefault()),
    organizationId: uuid('organization_id').notNull().references(() => organizations.id),
    supplierId: uuid('supplier_id').notNull(),
    productId: uuid('product_id').notNull(),
    poNumber: varchar('po_number', { length: 100 }).notNull(),
    currencyCode: varchar('currency_code', { length: 3 }).notNull().default('INR'),
    subtotalInMinorUnits: integer('subtotal_in_minor_units').notNull().default(0),
    quantity: integer('quantity').notNull(),
    unitPriceInMinorUnits: integer('unit_price_in_minor_units').notNull(),
    totalPriceInMinorUnits: integer('total_price_in_minor_units').notNull(),
    status: varchar('status', { length: 30 }).notNull().default('draft'),
    orderedAt: timestamp('ordered_at').notNull().default(sql`CURRENT_TIMESTAMP`),
    expectedAt: timestamp('expected_at'),
    createdAt: timestamp('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
    updatedAt: timestamp('updated_at').notNull().default(sql`CURRENT_TIMESTAMP`),
  },
  (table) => [
    index('purchase_orders_organization_id_idx').on(table.organizationId),
    uniqueIndex('purchase_orders_org_po_number_unique').on(table.organizationId, table.poNumber),
    uniqueIndex('purchase_orders_org_id_unique').on(table.organizationId, table.id),
    foreignKey({
      columns: [table.organizationId, table.supplierId],
      foreignColumns: [suppliers.organizationId, suppliers.id],
      name: 'purchase_orders_org_supplier_fk',
    }).onDelete('restrict'),
    check('purchase_orders_currency_check', sql`${table.currencyCode} = 'INR'`),
    check(
      'purchase_orders_status_check',
      sql`${table.status} IN ('draft', 'pending', 'partially_received', 'received', 'cancelled')`
    ),
    check('purchase_orders_subtotal_nonnegative', sql`${table.subtotalInMinorUnits} >= 0`),
    check('purchase_orders_quantity_positive', sql`${table.quantity} > 0`),
    check('purchase_orders_unit_price_nonnegative', sql`${table.unitPriceInMinorUnits} >= 0`),
    check(
      'purchase_orders_total_price_nonnegative',
      sql`${table.totalPriceInMinorUnits} >= 0`
    ),

    foreignKey({
      columns: [table.organizationId, table.productId],
      foreignColumns: [products.organizationId, products.id],
      name: 'purchase_orders_org_product_fk',
    }).onDelete('restrict'),
  ]
);
export type PurchaseOrder = typeof purchaseOrders.$inferSelect;
export type NewPurchaseOrder = typeof purchaseOrders.$inferInsert;

// -----------------------------------------------------------
// Purchase Order Items
// -----------------------------------------------------------
export const purchaseOrderItems = pgTable(
  'purchase_order_items',
  {
    id: uuid('id').primaryKey().default(uuidDefault()),
    organizationId: uuid('organization_id').notNull().references(() => organizations.id),
    purchaseOrderId: uuid('purchase_order_id').notNull(),
    productId: uuid('product_id').notNull(),
    orderedQuantity: integer('ordered_quantity').notNull(),
    receivedQuantity: integer('received_quantity').notNull().default(0),
    acceptedQuantity: integer('accepted_quantity').notNull().default(0),
    rejectedQuantity: integer('rejected_quantity').notNull().default(0),
    unitPriceInMinorUnits: integer('unit_price_in_minor_units').notNull(),
    totalPriceInMinorUnits: integer('total_price_in_minor_units').notNull(),
    createdAt: timestamp('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
    updatedAt: timestamp('updated_at').notNull().default(sql`CURRENT_TIMESTAMP`),
  },
  (table) => [
    uniqueIndex('po_items_org_id_unique').on(table.organizationId, table.id),
    foreignKey({
      columns: [table.organizationId, table.purchaseOrderId],
      foreignColumns: [purchaseOrders.organizationId, purchaseOrders.id],
      name: 'po_items_org_po_fk',
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.organizationId, table.productId],
      foreignColumns: [products.organizationId, products.id],
      name: 'po_items_org_product_fk',
    }).onDelete('restrict'),
    check('purchase_order_items_ordered_quantity_check', sql`${table.orderedQuantity} > 0`),
    check(
      'purchase_order_items_received_quantity_check',
      sql`${table.receivedQuantity} >= 0 AND ${table.receivedQuantity} <= ${table.orderedQuantity}`
    ),
    check('purchase_order_items_accepted_quantity_check', sql`${table.acceptedQuantity} >= 0`),
    check('purchase_order_items_rejected_quantity_check', sql`${table.rejectedQuantity} >= 0`),
    check(
      'purchase_order_items_quantity_check',
      sql`${table.acceptedQuantity}::bigint + ${table.rejectedQuantity}::bigint = ${table.receivedQuantity}::bigint`
    ),
    check('purchase_order_items_unit_price_check', sql`${table.unitPriceInMinorUnits} >= 0`),
    check(
      'purchase_order_items_total_price_check',
      sql`${table.totalPriceInMinorUnits}::bigint = ${table.orderedQuantity}::bigint * ${table.unitPriceInMinorUnits}::bigint`
    ),
  ]
);
export type PurchaseOrderItem = typeof purchaseOrderItems.$inferSelect;
export type NewPurchaseOrderItem = typeof purchaseOrderItems.$inferInsert;

// -----------------------------------------------------------
// Purchase Order Receipts
// -----------------------------------------------------------
export const purchaseOrderReceipts = pgTable(
  'purchase_order_receipts',
  {
    id: uuid('id').primaryKey().default(uuidDefault()),
    organizationId: uuid('organization_id').notNull().references(() => organizations.id),
    purchaseOrderId: uuid('purchase_order_id').notNull(),
    locationId: uuid('location_id').notNull(),
    receivedAt: timestamp('received_at').notNull().default(sql`CURRENT_TIMESTAMP`),
    receivedByUserId: uuid('received_by_user_id').notNull().references(() => users.id),
    deliveryNumber: integer('delivery_number').notNull(),
    totalReceivedQuantity: integer('total_received_quantity').notNull(),
    acceptedQuantity: integer('accepted_quantity').notNull(),
    rejectedQuantity: integer('rejected_quantity').notNull(),
  },
  (table) => [
    uniqueIndex('po_receipts_org_id_unique').on(table.organizationId, table.id),
    uniqueIndex('po_receipt_unique').on(table.purchaseOrderId, table.deliveryNumber),
    foreignKey({
      columns: [table.organizationId, table.purchaseOrderId],
      foreignColumns: [purchaseOrders.organizationId, purchaseOrders.id],
      name: 'po_receipts_org_po_fk',
    }).onDelete('restrict'),
    foreignKey({
      columns: [table.organizationId, table.locationId],
      foreignColumns: [locations.organizationId, locations.id],
      name: 'po_receipts_org_location_fk',
    }).onDelete('restrict'),
    check(
      'receipt_quantity_sum',
      sql`${table.acceptedQuantity}::bigint + ${table.rejectedQuantity}::bigint = ${table.totalReceivedQuantity}::bigint`
    ),
    check(
      'receipt_quantities_nonnegative',
      sql`${table.totalReceivedQuantity} >= 0 AND ${table.acceptedQuantity} >= 0 AND ${table.rejectedQuantity} >= 0`
    ),
  ]
);
export type PurchaseOrderReceipt = typeof purchaseOrderReceipts.$inferSelect;
export type NewPurchaseOrderReceipt = typeof purchaseOrderReceipts.$inferInsert;

// -----------------------------------------------------------
// Purchase Order Receipt Items
// -----------------------------------------------------------
export const purchaseOrderReceiptItems = pgTable(
  'purchase_order_receipt_items',
  {
    id: uuid('id').primaryKey().default(uuidDefault()),
    organizationId: uuid('organization_id').notNull().references(() => organizations.id),
    receiptId: uuid('receipt_id').notNull(),
    purchaseOrderItemId: uuid('purchase_order_item_id').notNull(),
    receivedQuantity: integer('received_quantity').notNull(),
    acceptedQuantity: integer('accepted_quantity').notNull(),
    rejectedQuantity: integer('rejected_quantity').notNull(),
    unitPriceInMinorUnits: integer('unit_price_in_minor_units').notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.organizationId, table.receiptId],
      foreignColumns: [purchaseOrderReceipts.organizationId, purchaseOrderReceipts.id],
      name: 'po_receipt_items_org_receipt_fk',
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.organizationId, table.purchaseOrderItemId],
      foreignColumns: [purchaseOrderItems.organizationId, purchaseOrderItems.id],
      name: 'po_receipt_items_org_item_fk',
    }).onDelete('restrict'),
    check('purchase_order_receipt_items_received_quantity_check', sql`${table.receivedQuantity} >= 0`),
    check('purchase_order_receipt_items_accepted_quantity_check', sql`${table.acceptedQuantity} >= 0`),
    check('purchase_order_receipt_items_rejected_quantity_check', sql`${table.rejectedQuantity} >= 0`),
    check(
      'purchase_order_receipt_items_quantity_check',
      sql`${table.acceptedQuantity}::bigint + ${table.rejectedQuantity}::bigint = ${table.receivedQuantity}::bigint`
    ),
    check('purchase_order_receipt_items_unit_price_check', sql`${table.unitPriceInMinorUnits} >= 0`),
  ]
);
export type PurchaseOrderReceiptItem = typeof purchaseOrderReceiptItems.$inferSelect;
export type NewPurchaseOrderReceiptItem = typeof purchaseOrderReceiptItems.$inferInsert;

// -----------------------------------------------------------
// Sale Transactions (defined BEFORE saleItems/returns to satisfy relational order)
// -----------------------------------------------------------
export const saleTransactions = pgTable(
  'sale_transactions',
  {
    id: uuid('id').primaryKey().default(uuidDefault()),
    organizationId: uuid('organization_id').notNull().references(() => organizations.id),
    currencyCode: varchar('currency_code', { length: 3 }).notNull().default('INR'),
    totalPriceInMinorUnits: integer('total_price_in_minor_units').notNull(),
    soldAt: timestamp('sold_at').notNull().default(sql`CURRENT_TIMESTAMP`),
    createdAt: timestamp('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
  },
  (table) => [
    index('sale_transactions_org_created_idx').on(table.organizationId, table.createdAt),
    uniqueIndex('sale_transactions_org_id_unique').on(table.organizationId, table.id),
    check('sale_transactions_currency_check', sql`${table.currencyCode} = 'INR'`),
    check('sale_transactions_total_price_nonnegative', sql`${table.totalPriceInMinorUnits} >= 0`),
  ]
);
export type SaleTransaction = typeof saleTransactions.$inferSelect;
export type NewSaleTransaction = typeof saleTransactions.$inferInsert;

// -----------------------------------------------------------
// Sale Items
// -----------------------------------------------------------
export const saleItems = pgTable(
  'sale_items',
  {
    id: uuid('id').primaryKey().default(uuidDefault()),
    organizationId: uuid('organization_id').notNull().references(() => organizations.id),
    transactionId: uuid('transaction_id').notNull(),
    productId: uuid('product_id').notNull(),
    quantity: integer('quantity').notNull(),
    unitPriceInMinorUnits: integer('unit_price_in_minor_units').notNull(),
    totalPriceInMinorUnits: integer('total_price_in_minor_units').notNull(),
  },
  (table) => [
    index('sale_items_transaction_id_idx').on(table.transactionId),
    index('sale_items_product_id_idx').on(table.productId),
    uniqueIndex('sale_items_org_prod_id_unique').on(table.organizationId, table.productId, table.id),
    foreignKey({
      columns: [table.organizationId, table.transactionId],
      foreignColumns: [saleTransactions.organizationId, saleTransactions.id],
      name: 'sale_items_org_tx_fk',
    }).onDelete('restrict'),
    foreignKey({
      columns: [table.organizationId, table.productId],
      foreignColumns: [products.organizationId, products.id],
      name: 'sale_items_org_product_fk',
    }).onDelete('restrict'),
    check('sale_items_quantity_positive', sql`${table.quantity} > 0`),
    check('sale_items_unit_price_nonnegative', sql`${table.unitPriceInMinorUnits} >= 0`),
    check(
      'sale_items_total_price_check',
      sql`${table.totalPriceInMinorUnits}::bigint = ${table.quantity}::bigint * ${table.unitPriceInMinorUnits}::bigint`
    ),
  ]
);
export type SaleItem = typeof saleItems.$inferSelect;
export type NewSaleItem = typeof saleItems.$inferInsert;

// Optional HTTP retry protection for checkout. A key is scoped to one tenant,
// and its transaction is linked after all stock and sale writes succeed.
export const saleIdempotencyKeys = pgTable(
  'sale_idempotency_keys',
  {
    id: uuid('id').primaryKey().default(uuidDefault()),
    organizationId: uuid('organization_id').notNull().references(() => organizations.id, { onDelete: 'cascade' }),
    key: varchar('idempotency_key', { length: 128 }).notNull(),
    requestHash: varchar('request_hash', { length: 64 }).notNull(),
    transactionId: uuid('transaction_id'),
    createdAt: timestamp('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
  },
  (table) => [
    uniqueIndex('sale_idempotency_org_key_unique').on(table.organizationId, table.key),
    foreignKey({
      columns: [table.organizationId, table.transactionId],
      foreignColumns: [saleTransactions.organizationId, saleTransactions.id],
      name: 'sale_idempotency_org_transaction_fk',
    }).onDelete('restrict'),
    check('sale_idempotency_key_nonempty', sql`length(trim(${table.key})) > 0`),
  ]
);
export type SaleIdempotencyKey = typeof saleIdempotencyKeys.$inferSelect;

// -----------------------------------------------------------
// Returns
// -----------------------------------------------------------
export const returns = pgTable(
  'returns',
  {
    id: uuid('id').primaryKey().default(uuidDefault()),
    organizationId: uuid('organization_id').notNull().references(() => organizations.id),
    productId: uuid('product_id').notNull(),
    quantity: integer('quantity').notNull(),
    reason: text('reason'),
    status: varchar('status', { length: 20 }).notNull().default('pending'),
    returnedAt: timestamp('returned_at').notNull().default(sql`CURRENT_TIMESTAMP`),
    createdAt: timestamp('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
  },
  (table) => [
    index('returns_organization_id_idx').on(table.organizationId),
    index('returns_product_id_idx').on(table.productId),

    foreignKey({
      columns: [table.organizationId, table.productId],
      foreignColumns: [products.organizationId, products.id],
      name: 'returns_org_product_fk',
    }).onDelete('restrict'),

    check(
      'returns_status_check',
      sql`${table.status} IN ('pending', 'approved', 'rejected', 'received')`
    ),
    check('returns_quantity_positive', sql`${table.quantity} > 0`),
  ]
);

export type Return = typeof returns.$inferSelect;
export type NewReturn = typeof returns.$inferInsert;

// -----------------------------------------------------------
// Stock Events
// -----------------------------------------------------------
export const stockEvents = pgTable(
  'stock_events',
  {
    id: uuid('id').primaryKey().default(uuidDefault()),
    organizationId: uuid('organization_id').notNull().references(() => organizations.id),
    productId: uuid('product_id').notNull(),
    eventType: varchar('event_type', { length: 50 }).notNull(),
    quantity: integer('quantity').notNull(),
    reason: text('reason'),
    createdAt: timestamp('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
  },
  (table) => [
    foreignKey({
      columns: [table.organizationId, table.productId],
      foreignColumns: [products.organizationId, products.id],
      name: 'stock_events_org_product_fk',
    }).onDelete('restrict'),
    index('stock_events_org_product_idx').on(table.organizationId, table.productId),
    check(
      'stock_events_type_check',
      sql`${table.eventType} IN ('STOCK_IN', 'STOCK_OUT','SALE', 'RETURN')`
    ),
    check('stock_events_quantity_positive', sql`${table.quantity} > 0`),
  ]
);

export type StockEvent = typeof stockEvents.$inferSelect;
export type NewStockEvent = typeof stockEvents.$inferInsert;

// -----------------------------------------------------------
// Forecasts
// -----------------------------------------------------------
export const forecasts = pgTable(
  'forecasts',
  {
    id: uuid('id').primaryKey().default(uuidDefault()),
    organizationId: uuid('organization_id').notNull().references(() => organizations.id),
    productId: uuid('product_id').notNull(),
    forecastDate: timestamp('forecast_date').notNull(),
    predictedQuantity: integer('predicted_quantity').notNull(),
    modelName: varchar('model_name', { length: 100 }).notNull(),
    confidence: numeric('confidence'),
    createdAt: timestamp('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
  },
  (table) => [
    foreignKey({
      columns: [table.organizationId, table.productId],
      foreignColumns: [products.organizationId, products.id],
      name: 'forecasts_org_product_fk',
    }).onDelete('restrict'),
    index('forecasts_org_product_idx').on(table.organizationId, table.productId),
  ]
);
export type Forecast = typeof forecasts.$inferSelect;
export type NewForecast = typeof forecasts.$inferInsert;

// -----------------------------------------------------------
// Replenishments
// -----------------------------------------------------------
export const replenishments = pgTable(
  'replenishments',
  {
    id: uuid('id').primaryKey().default(uuidDefault()),
    organizationId: uuid('organization_id').notNull().references(() => organizations.id),
    productId: uuid('product_id').notNull(),
    recommendedQuantity: integer('recommended_quantity').notNull(),
    reason: text('reason'),
    status: varchar('status', { length: 20 }).notNull().default('pending'),
    createdAt: timestamp('created_at').notNull().default(sql`CURRENT_TIMESTAMP`),
    updatedAt: timestamp('updated_at').notNull().default(sql`CURRENT_TIMESTAMP`),
  },
  (table) => [
    foreignKey({
      columns: [table.organizationId, table.productId],
      foreignColumns: [products.organizationId, products.id],
      name: 'replenishments_org_product_fk',
    }).onDelete('restrict'),
    uniqueIndex('replenishments_org_prod_pending_unique')
      .on(table.organizationId, table.productId)
      .where(sql`${table.status} = 'pending'`),
    index('replenishments_org_product_idx').on(table.organizationId, table.productId),
  ]
);
export type Replenishment = typeof replenishments.$inferSelect;
export type NewReplenishment = typeof replenishments.$inferInsert;

// -----------------------------------------------------------
// Sales Compatibility View (declaration only; view SQL not deployed in this phase)
// -----------------------------------------------------------
export const sales = pgView('sales', {
  id: uuid('id').primaryKey(),
  organizationId: uuid('organization_id').notNull(),
  productId: uuid('product_id').notNull(),
  quantity: integer('quantity').notNull(),
  unitPriceInCents: integer('unit_price_in_cents').notNull(),
  totalPriceInCents: integer('total_price_in_cents').notNull(),
  soldAt: timestamp('sold_at').notNull(),
  createdAt: timestamp('created_at').notNull(),
}).existing();
export type Sale = typeof sales.$inferSelect;
