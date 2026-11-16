import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { Client, type QueryResultRow } from 'pg';
import { loadEnvironmentFiles } from '../src/config/env-loader';

type SourceValue = string | number | null;
type SourceRow = Record<string, SourceValue>;
type TargetRow = Record<string, unknown>;
type ValueKind = 'string' | 'integer' | 'boolean' | 'timestamp' | 'uuid';
type SourceTable = { name: string; columns: string[]; kinds: Record<string, ValueKind> };

const SOURCE_PATH = path.resolve(
  __dirname,
  '../../../database/backups/inventix_pre_postgres_20261116_232436.db'
);
const SOURCE_DISPLAY_PATH = 'database/backups/inventix_pre_postgres_20261116_232436.db';
const MIGRATION_JOURNAL_PATH = path.resolve(__dirname, '../drizzle/pg/meta/_journal.json');
const SOURCE_KEY = 'inventix-sqlite-backup-20261116-v1';
const FINGERPRINT_VERSION = 1;
const UUID_NAMESPACE = '2f1b44e0-6af7-5a0d-9c2a-d38cb2b99d41';
const MIGRATION_ADVISORY_LOCK = 731941202;
const POSTGRES_INTEGER_MIN = -2_147_483_648;
const POSTGRES_INTEGER_MAX = 2_147_483_647;
let currentStage = 'importer startup';

const SOURCE_TABLES: SourceTable[] = [
  {
    name: 'users',
    columns: [
      'id',
      'name',
      'email',
      'password_hash',
      'role',
      'created_at',
      'updated_at',
      'is_active',
    ],
    kinds: {
      id: 'uuid',
      name: 'string',
      email: 'string',
      password_hash: 'string',
      role: 'string',
      created_at: 'timestamp',
      updated_at: 'timestamp',
      is_active: 'boolean',
    },
  },
  {
    name: 'organizations',
    columns: ['id', 'name', 'status', 'created_at', 'updated_at'],
    kinds: {
      id: 'uuid',
      name: 'string',
      status: 'string',
      created_at: 'timestamp',
      updated_at: 'timestamp',
    },
  },
  {
    name: 'organization_memberships',
    columns: [
      'id',
      'organization_id',
      'user_id',
      'role',
      'status',
      'created_at',
      'updated_at',
      'ended_at',
    ],
    kinds: {
      id: 'uuid',
      organization_id: 'uuid',
      user_id: 'uuid',
      role: 'string',
      status: 'string',
      created_at: 'timestamp',
      updated_at: 'timestamp',
      ended_at: 'timestamp',
    },
  },
  {
    name: 'products',
    columns: [
      'id',
      'organization_id',
      'name',
      'sku',
      'description',
      'category',
      'barcode',
      'unit_price_in_cents',
      'created_at',
      'updated_at',
    ],
    kinds: {
      id: 'uuid',
      organization_id: 'uuid',
      name: 'string',
      sku: 'string',
      description: 'string',
      category: 'string',
      barcode: 'string',
      unit_price_in_cents: 'integer',
      created_at: 'timestamp',
      updated_at: 'timestamp',
    },
  },
  {
    name: 'inventory',
    columns: [
      'id',
      'product_id',
      'quantity',
      'reserved_quantity',
      'reorder_level',
      'created_at',
      'updated_at',
    ],
    kinds: {
      id: 'uuid',
      product_id: 'uuid',
      quantity: 'integer',
      reserved_quantity: 'integer',
      reorder_level: 'integer',
      created_at: 'timestamp',
      updated_at: 'timestamp',
    },
  },
  {
    name: 'stock_events',
    columns: ['id', 'product_id', 'event_type', 'quantity', 'reason', 'created_at'],
    kinds: {
      id: 'uuid',
      product_id: 'uuid',
      event_type: 'string',
      quantity: 'integer',
      reason: 'string',
      created_at: 'timestamp',
    },
  },
  {
    name: 'sales',
    columns: [
      'id',
      'product_id',
      'quantity',
      'unit_price_in_cents',
      'total_price_in_cents',
      'sold_at',
      'created_at',
    ],
    kinds: {
      id: 'uuid',
      product_id: 'uuid',
      quantity: 'integer',
      unit_price_in_cents: 'integer',
      total_price_in_cents: 'integer',
      sold_at: 'timestamp',
      created_at: 'timestamp',
    },
  },
  {
    name: 'organization_audit_events',
    columns: [
      'id',
      'organization_id',
      'actor_user_id',
      'target_membership_id',
      'action',
      'outcome',
      'reason',
      'created_at',
    ],
    kinds: {
      id: 'uuid',
      organization_id: 'uuid',
      actor_user_id: 'uuid',
      target_membership_id: 'uuid',
      action: 'string',
      outcome: 'string',
      reason: 'string',
      created_at: 'timestamp',
    },
  },
];

const EXPECTED_SOURCE_COUNTS: Record<string, number> = {
  users: 1,
  organizations: 1,
  organization_memberships: 1,
  products: 1,
  inventory: 1,
  stock_events: 3,
  sales: 3,
  organization_audit_events: 1,
};

const EMPTY_SOURCE_TABLES = [
  'locations',
  'suppliers',
  'purchase_orders',
  // The following tables are present in the PostgreSQL schema but have no counterpart in the SQLite backup.
  // They are treated as target‑only tables and are intentionally omitted from validation.
  // purchase_order_items, purchase_order_receipt_items
  'purchase_order_receipts',
  'returns',
  'forecasts',
  'replenishments',
];
// Target‑only tables (no SQLite source). Left empty in the import.
const TARGET_ONLY_TABLES = [
  'purchase_order_items',
  'purchase_order_receipt_items',
];

const BUSINESS_TABLES = [
  'users',
  'organizations',
  'organization_memberships',
  'locations',
  'organization_audit_events',
  'products',
  'inventory',
  'suppliers',
  'purchase_orders',
  'purchase_order_items',
  'purchase_order_receipts',
  'purchase_order_receipt_items',
  'sale_transactions',
  'sale_items',
  'sale_idempotency_keys',
  'returns',
  'stock_events',
  'forecasts',
  'replenishments',
];

const TARGET_INSERT_ORDER = [
  'users',
  'organizations',
  'organization_memberships',
  'products',
  'inventory',
  'sale_transactions',
  'sale_items',
  'stock_events',
  'organization_audit_events',
];

type Snapshot = {
  rows: Record<string, SourceRow[]>;
  fingerprint: string;
  counts: Record<string, number>;
};

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new ImporterValidationError(message);
}

class ImporterValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ImporterValidationError';
  }
}

function formatSafeDiagnostic(stage: string, error: unknown): string {
  const rawName = error instanceof Error ? error.name : 'Error';
  const name = /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(rawName) ? rawName : 'Error';
  const rawCode =
    typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : '';
  const code = /^[A-Za-z0-9_]{1,32}$/.test(rawCode) ? rawCode : undefined;
  const message =
    error instanceof ImporterValidationError
      ? error.message
      : code?.startsWith('SQLITE_')
        ? 'SQLite source operation failed; low-level details withheld.'
        : code
          ? 'PostgreSQL or runtime operation failed; low-level details withheld.'
          : 'Unexpected operation failed; detailed message withheld.';
  return `Importer failed during ${stage} (${name})${code ? ` [code ${code}]` : ''}: ${message}`;
}

function quoteIdentifier(identifier: string): string {
  assert(/^[a-z_][a-z0-9_]*$/.test(identifier), 'Unsafe SQL identifier in importer configuration.');
  return `"${identifier}"`;
}

function normalizeTimestamp(value: string): string {
  return value
    .replace(' ', 'T')
    .replace(/\.(\d+?)0+$/, (_match, digits: string) => (digits ? `.${digits}` : ''))
    .replace(/\.0+$/, '');
}

function isValidTimestamp(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,6}))?$/.exec(value);
  if (!match) return false;
  const [year, month, day, hour, minute, second] = match.slice(1, 7).map(Number);
  const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const daysInMonth = [31, leapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return (
    month >= 1 &&
    month <= 12 &&
    day >= 1 &&
    day <= daysInMonth[month - 1] &&
    hour >= 0 &&
    hour <= 23 &&
    minute >= 0 &&
    minute <= 59 &&
    second >= 0 &&
    second <= 59
  );
}

function frame(tag: string, value: string): Buffer {
  const bytes = Buffer.from(value, 'utf8');
  return Buffer.concat([Buffer.from(`${tag}${bytes.byteLength}:`, 'utf8'), bytes]);
}

function canonicalValue(value: SourceValue, kind: ValueKind): Buffer {
  if (value === null) return Buffer.from('N', 'ascii');
  switch (kind) {
    case 'string':
      assert(typeof value === 'string', 'Source text field has an unexpected SQLite type.');
      return frame('S', value);
    case 'uuid':
      assert(typeof value === 'string', 'Source UUID field has an unexpected SQLite type.');
      return frame('S', value);
    case 'integer':
      assert(
        typeof value === 'number' && Number.isSafeInteger(value),
        'Source integer field is invalid.'
      );
      return frame('I', String(value));
    case 'boolean':
      assert(value === 0 || value === 1, 'Legacy boolean must be integer 0 or 1.');
      return frame('B', value === 1 ? 'true' : 'false');
    case 'timestamp':
      assert(
        typeof value === 'string' && isValidTimestamp(value),
        'Source timestamp is invalid or has a timezone.'
      );
      return frame('D', normalizeTimestamp(value));
  }
}

function validateValue(
  table: SourceTable,
  column: string,
  value: SourceValue,
  required: boolean
): void {
  if (value === null) {
    assert(!required, `Required source field is NULL: ${table.name}.${column}.`);
    return;
  }
  const kind = table.kinds[column];
  switch (kind) {
    case 'uuid':
      assert(
        typeof value === 'string' &&
          /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value),
        `Invalid UUID in ${table.name}.${column}.`
      );
      break;
    case 'integer':
      assert(
        typeof value === 'number' &&
          Number.isSafeInteger(value) &&
          value >= POSTGRES_INTEGER_MIN &&
          value <= POSTGRES_INTEGER_MAX,
        `Invalid PostgreSQL integer in ${table.name}.${column}.`
      );
      break;
    case 'boolean':
      assert(value === 0 || value === 1, `Invalid legacy boolean in ${table.name}.${column}.`);
      break;
    case 'timestamp':
      assert(
        typeof value === 'string' && isValidTimestamp(value),
        `Invalid wall-clock timestamp in ${table.name}.${column}.`
      );
      break;
    case 'string':
      assert(typeof value === 'string', `Invalid SQLite text value in ${table.name}.${column}.`);
      break;
  }
}

function readSourceSnapshot(): Snapshot {
  const sqlite = new Database(SOURCE_PATH, { readonly: true, fileMustExist: true });
  try {
    sqlite.exec('BEGIN DEFERRED');
    sqlite.prepare('SELECT name FROM sqlite_master ORDER BY name LIMIT 1').get();
    const integrity = sqlite.pragma('integrity_check') as Array<{ integrity_check: string }>;
    assert(
      integrity.length === 1 && integrity[0].integrity_check === 'ok',
      'Source SQLite integrity check failed.'
    );
    const foreignKeyViolations = sqlite.pragma('foreign_key_check') as unknown[];
    assert(foreignKeyViolations.length === 0, 'Source SQLite foreign-key check failed.');

    const sourceTables = new Set(
      (
        sqlite
          .prepare(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'"
          )
          .all() as Array<{ name: string }>
      ).map((row) => row.name)
    );
    const rows: Record<string, SourceRow[]> = {};
    const counts: Record<string, number> = {};
    const fingerprintParts: Buffer[] = [
      Buffer.from('INVENTIX-SQLITE-SOURCE-FINGERPRINT\nVERSION=1\n', 'utf8'),
    ];

    for (const table of SOURCE_TABLES) {
      assert(sourceTables.has(table.name), `Required source table is missing: ${table.name}.`);
      const columnInfo = sqlite
        .prepare(`PRAGMA table_info(${quoteSqliteIdentifier(table.name)})`)
        .all() as Array<{ name: string; type: string; notnull: number; pk: number }>;
      const actualColumns = columnInfo.map((column) => column.name);
      assert(
        table.columns.every((column) => actualColumns.includes(column)) &&
          actualColumns.length === table.columns.length,
        `Unexpected source columns in ${table.name}.`
      );
      const required = new Set(
        columnInfo
          .filter((column) => column.notnull === 1 || column.pk > 0)
          .map((column) => column.name)
      );
      const selectedColumns = table.columns.map(quoteSqliteIdentifier).join(', ');
      const idColumn = quoteSqliteIdentifier('id');
      rows[table.name] = sqlite
        .prepare(
          `SELECT ${selectedColumns} FROM ${quoteSqliteIdentifier(table.name)} ORDER BY ${idColumn} COLLATE BINARY`
        )
        .all() as SourceRow[];
      counts[table.name] = rows[table.name].length;
      assert(
        counts[table.name] === EXPECTED_SOURCE_COUNTS[table.name],
        `Source snapshot row count changed for ${table.name}.`
      );

      fingerprintParts.push(frame('T', table.name), frame('C', String(table.columns.length)));
      for (const column of table.columns) fingerprintParts.push(frame('K', column));
      fingerprintParts.push(frame('R', String(rows[table.name].length)));
      for (const row of rows[table.name]) {
        fingerprintParts.push(Buffer.from('r', 'ascii'));
        for (const column of table.columns) {
          const value = row[column];
          validateValue(table, column, value, required.has(column));
          fingerprintParts.push(canonicalValue(value, table.kinds[column]));
        }
      }
      fingerprintParts.push(Buffer.from('E', 'ascii'));
    }

    for (const name of EMPTY_SOURCE_TABLES) {
      assert(sourceTables.has(name), `Expected empty legacy source table is missing: ${name}.`);
      const count = (
        sqlite.prepare(`SELECT COUNT(*) AS count FROM ${quoteSqliteIdentifier(name)}`).get() as {
          count: number;
        }
      ).count;
      assert(count === 0, `Unexpected unmapped source records found in ${name}.`);
    }

    const fingerprint = crypto
      .createHash('sha256')
      .update(Buffer.concat(fingerprintParts))
      .digest('hex');
    const snapshot = { rows, fingerprint, counts };
    validateBusinessMappings(snapshot);
    sqlite.exec('ROLLBACK');
    return snapshot;
  } catch (error) {
    try {
      sqlite.exec('ROLLBACK');
    } catch {
      /* transaction may already be closed */
    }
    throw error;
  } finally {
    sqlite.close();
  }
}

function quoteSqliteIdentifier(identifier: string): string {
  assert(
    /^[a-z_][a-z0-9_]*$/.test(identifier),
    'Unsafe SQLite identifier in importer configuration.'
  );
  return `"${identifier}"`;
}

function validateBusinessMappings(snapshot: Snapshot): void {
  const { rows } = snapshot;
  const organizations = new Set(rows.organizations.map((row) => row.id));
  const users = new Set(rows.users.map((row) => row.id));
  const memberships = new Set(rows.organization_memberships.map((row) => row.id));
  const products = new Map(rows.products.map((row) => [row.id, row]));

  assert(
    rows.users.every((row) => row.is_active === 0 || row.is_active === 1),
    'Invalid user active flag.'
  );
  assert(
    rows.organizations.every((row) => ['active', 'suspended'].includes(String(row.status))),
    'Unsupported organization status.'
  );
  assert(
    rows.organization_memberships.every(
      (row) =>
        organizations.has(String(row.organization_id)) &&
        users.has(String(row.user_id)) &&
        ['Owner', 'Manager', 'Staff'].includes(String(row.role)) &&
        ((row.status === 'active' && row.ended_at === null) ||
          (row.status === 'removed' && row.ended_at !== null))
    ),
    'Invalid membership role, status, or relationship.'
  );
  assert(
    rows.products.every(
      (row) =>
        organizations.has(String(row.organization_id)) && Number(row.unit_price_in_cents) >= 0
    ),
    'Invalid product organization or price.'
  );
  assert(
    rows.inventory.every(
      (row) =>
        products.has(String(row.product_id)) &&
        Number(row.quantity) >= 0 &&
        Number(row.reserved_quantity) >= 0 &&
        Number(row.reorder_level) >= 0 &&
        Number(row.reserved_quantity) <= Number(row.quantity)
    ),
    'Invalid inventory values or product relationship.'
  );
  assert(
    rows.stock_events.every(
      (row) =>
        products.has(String(row.product_id)) &&
        ['STOCK_IN', 'STOCK_OUT', 'SALE', 'RETURN'].includes(String(row.event_type)) &&
        Number(row.quantity) > 0
    ),
    'Invalid stock event or product relationship.'
  );
  assert(
    rows.sales.every(
      (row) =>
        products.has(String(row.product_id)) &&
        Number(row.quantity) > 0 &&
        Number(row.unit_price_in_cents) >= 0 &&
        Number(row.total_price_in_cents) >= 0 &&
        Number(row.total_price_in_cents) === Number(row.quantity) * Number(row.unit_price_in_cents)
    ),
    'Invalid sale quantity, amount, or product relationship.'
  );
  assert(
    rows.organization_audit_events.every(
      (row) =>
        organizations.has(String(row.organization_id)) &&
        users.has(String(row.actor_user_id)) &&
        (row.target_membership_id === null || memberships.has(String(row.target_membership_id)))
    ),
    'Invalid audit-event relationship.'
  );

  const varcharLimits: Array<[string, string, number]> = [
    ['users', 'name', 255],
    ['users', 'email', 255],
    ['users', 'role', 50],
    ['organizations', 'name', 255],
    ['organizations', 'status', 20],
    ['organization_memberships', 'role', 20],
    ['organization_memberships', 'status', 20],
    ['products', 'name', 255],
    ['products', 'sku', 100],
    ['products', 'category', 100],
    ['products', 'barcode', 100],
    ['stock_events', 'event_type', 50],
    ['organization_audit_events', 'action', 100],
    ['organization_audit_events', 'outcome', 100],
  ];
  for (const [table, column, limit] of varcharLimits) {
    assert(
      rows[table].every((row) => row[column] === null || [...String(row[column])].length <= limit),
      `PostgreSQL varchar limit exceeded for ${table}.${column}.`
    );
  }

  const saleEventMatches = rows.sales.map(
    (sale) =>
      rows.stock_events.filter(
        (event) =>
          event.event_type === 'SALE' &&
          event.product_id === sale.product_id &&
          event.quantity === sale.quantity &&
          event.created_at === sale.sold_at
      ).length
  );
  assert(
    saleEventMatches.every((count) => count === 1),
    'Each historical sale must match one existing SALE stock event.'
  );
  const matchedSaleEvents = rows.stock_events.filter(
    (event) =>
      event.event_type === 'SALE' &&
      rows.sales.filter(
        (sale) =>
          sale.product_id === event.product_id &&
          sale.quantity === event.quantity &&
          event.created_at === sale.sold_at
      ).length === 1
  );
  assert(
    matchedSaleEvents.length === rows.sales.length,
    'Historical SALE stock events do not map one-to-one to source sales.'
  );
}

function uuidV5(namespace: string, name: string): string {
  const namespaceBytes = Buffer.from(namespace.replace(/-/g, ''), 'hex');
  assert(namespaceBytes.length === 16, 'Configured UUIDv5 namespace is invalid.');
  const digest = crypto
    .createHash('sha1')
    .update(Buffer.concat([namespaceBytes, Buffer.from(name, 'utf8')]))
    .digest();
  digest[6] = (digest[6] & 0x0f) | 0x50;
  digest[8] = (digest[8] & 0x3f) | 0x80;
  const hex = digest.subarray(0, 16).toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function buildTargetRows(snapshot: Snapshot): Record<string, TargetRow[]> {
  const { rows } = snapshot;
  const productOrganizations = new Map(
    rows.products.map((row) => [String(row.id), String(row.organization_id)])
  );
  const transactions: TargetRow[] = [];
  const items: TargetRow[] = [];
  const usedTransactionIds = new Set<string>();

  for (const sale of rows.sales) {
    const sourceSaleId = String(sale.id);
    const transactionId = uuidV5(
      UUID_NAMESPACE,
      `inventix-sqlite-v1:${snapshot.fingerprint}:sale:${sourceSaleId.toLowerCase()}`
    );
    assert(
      !usedTransactionIds.has(transactionId),
      'Deterministic sale transaction UUID collision.'
    );
    usedTransactionIds.add(transactionId);
    const organizationId = productOrganizations.get(String(sale.product_id));
    assert(organizationId, 'Sale product organization is missing.');
    const transaction: TargetRow = {
      id: transactionId,
      organization_id: organizationId,
      currency_code: 'INR',
      total_price_in_minor_units: sale.total_price_in_cents,
      sold_at: sale.sold_at,
      created_at: sale.created_at,
    };
    const item: TargetRow = {
      id: sourceSaleId,
      organization_id: organizationId,
      transaction_id: transactionId,
      product_id: sale.product_id,
      quantity: sale.quantity,
      unit_price_in_minor_units: sale.unit_price_in_cents,
      total_price_in_minor_units: sale.total_price_in_cents,
    };
    transactions.push(transaction);
    items.push(item);
  }

  return {
    users: rows.users.map((row) => ({ ...row, is_active: row.is_active === 1 })),
    organizations: rows.organizations.map((row) => ({ ...row, default_currency_code: 'INR' })),
    organization_memberships: rows.organization_memberships.map((row) => ({ ...row })),
    products: rows.products.map((row) => {
      const { unit_price_in_cents, ...product } = row;
      return { ...product, unit_price_in_minor_units: unit_price_in_cents };
    }),
    inventory: rows.inventory.map((row) => ({
      ...row,
      organization_id: productOrganizations.get(String(row.product_id)),
      location_id: null,
    })),
    sale_transactions: transactions,
    sale_items: items,
    stock_events: rows.stock_events.map((row) => ({
      ...row,
      organization_id: productOrganizations.get(String(row.product_id)),
    })),
    organization_audit_events: rows.organization_audit_events.map((row) => ({ ...row })),
  };
}

const TARGET_COLUMNS: Record<string, string[]> = {
  users: ['id', 'name', 'email', 'password_hash', 'role', 'is_active', 'created_at', 'updated_at'],
  organizations: ['id', 'name', 'status', 'default_currency_code', 'created_at', 'updated_at'],
  organization_memberships: [
    'id',
    'organization_id',
    'user_id',
    'role',
    'status',
    'created_at',
    'updated_at',
    'ended_at',
  ],
  products: [
    'id',
    'organization_id',
    'name',
    'sku',
    'description',
    'category',
    'barcode',
    'unit_price_in_minor_units',
    'created_at',
    'updated_at',
  ],
  inventory: [
    'id',
    'organization_id',
    'product_id',
    'location_id',
    'quantity',
    'reserved_quantity',
    'reorder_level',
    'created_at',
    'updated_at',
  ],
  sale_transactions: [
    'id',
    'organization_id',
    'currency_code',
    'total_price_in_minor_units',
    'sold_at',
    'created_at',
  ],
  sale_items: [
    'id',
    'organization_id',
    'transaction_id',
    'product_id',
    'quantity',
    'unit_price_in_minor_units',
    'total_price_in_minor_units',
  ],
  stock_events: [
    'id',
    'organization_id',
    'product_id',
    'event_type',
    'quantity',
    'reason',
    'created_at',
  ],
  organization_audit_events: [
    'id',
    'organization_id',
    'actor_user_id',
    'target_membership_id',
    'action',
    'outcome',
    'reason',
    'created_at',
  ],
};

const UUID_COLUMNS = new Set([
  'id',
  'organization_id',
  'user_id',
  'product_id',
  'actor_user_id',
  'target_membership_id',
  'transaction_id',
]);
const TIMESTAMP_COLUMNS = new Set(['created_at', 'updated_at', 'ended_at', 'sold_at']);

function canonicalTargetValue(column: string, value: unknown): unknown {
  if (value === null || value === undefined) return null;
  if (UUID_COLUMNS.has(column)) return String(value).toLowerCase();
  if (TIMESTAMP_COLUMNS.has(column)) {
    if (typeof value !== 'string')
      throw new Error(`PostgreSQL timestamp comparison returned an unexpected type for ${column}.`);
    return normalizeTimestamp(value);
  }
  return value;
}

function targetProjection(table: string, columns: string[]): string {
  return columns
    .map((column) => {
      const identifier = quoteIdentifier(column);
      if (TIMESTAMP_COLUMNS.has(column))
        return `to_char(${identifier}, 'YYYY-MM-DD HH24:MI:SS.US') AS ${identifier}`;
      return UUID_COLUMNS.has(column) ? `${identifier}::text AS ${identifier}` : identifier;
    })
    .join(', ');
}

async function compareRows(
  client: Client,
  table: string,
  expectedRows: TargetRow[]
): Promise<void> {
  if (expectedRows.length === 0) return;
  const columns = TARGET_COLUMNS[table];
  assert(columns, `No comparison column mapping configured for ${table}.`);
  const projection = targetProjection(table, columns);
  const ids = expectedRows.map((row) => String(row.id));
  const result = await client.query(
    `SELECT ${projection} FROM public.${quoteIdentifier(table)} WHERE id = ANY($1::uuid[])`,
    [ids]
  );
  const actualById = new Map(
    (result.rows as QueryResultRow[]).map((row) => [String(row.id).toLowerCase(), row as TargetRow])
  );
  assert(actualById.size === expectedRows.length, `Imported row count mismatch in ${table}.`);
  for (const expected of expectedRows) {
    const actual = actualById.get(String(expected.id).toLowerCase());
    assert(actual, `Imported source ID is missing from ${table}.`);
    for (const column of columns) {
      assert(
        canonicalTargetValue(column, actual[column]) ===
          canonicalTargetValue(column, expected[column]),
        `Imported field mismatch in ${table}.${column}.`
      );
    }
  }
}

async function tableExists(client: Client, table: string): Promise<boolean> {
  const result = await client.query('SELECT to_regclass($1) IS NOT NULL AS present', [
    `public.${table}`,
  ]);
  return result.rows[0]?.present === true;
}

async function assertMetadataTableShape(
  client: Client,
  table: string,
  expected: Array<[string, string, boolean]>
): Promise<void> {
  const result = await client.query(
    `SELECT column_name, data_type, is_nullable FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1 ORDER BY ordinal_position`,
    [table]
  );
  const actual = result.rows.map(
    (row) =>
      [row.column_name as string, row.data_type as string, row.is_nullable === 'YES'] as const
  );
  assert(
    JSON.stringify(actual) === JSON.stringify(expected),
    `Import metadata table ${table} exists with an incompatible definition.`
  );
  const constraints = await client.query(
    `SELECT conname, convalidated FROM pg_constraint c JOIN pg_class r ON r.oid = c.conrelid JOIN pg_namespace n ON n.oid = r.relnamespace WHERE n.nspname = 'public' AND r.relname = $1`,
    [table]
  );
  const requiredConstraints =
    table === 'inventix_sqlite_import_runs'
      ? [
          'inventix_sqlite_import_runs_pkey',
          'inventix_sqlite_import_runs_fingerprint_version_check',
          'inventix_sqlite_import_runs_status_check',
          'inventix_sqlite_import_runs_completion_check',
        ]
      : [
          'inventix_sqlite_sale_mapping_pkey',
          'inventix_sqlite_sale_mapping_transaction_id_key',
          'inventix_sqlite_sale_mapping_source_key_fkey',
          'inventix_sqlite_sale_mapping_transaction_id_fkey',
        ];
  const found = new Map(
    constraints.rows.map((row) => [String(row.conname), row.convalidated === true])
  );
  assert(
    requiredConstraints.every((name) => found.get(name) === true),
    `Import metadata table ${table} is missing a required validated constraint.`
  );
}

async function inspectMetadata(client: Client): Promise<'absent' | 'present'> {
  const runExists = await tableExists(client, 'inventix_sqlite_import_runs');
  const mapExists = await tableExists(client, 'inventix_sqlite_sale_mapping');
  assert(
    runExists === mapExists,
    'Only one import metadata table exists; target state is ambiguous.'
  );
  if (!runExists) return 'absent';
  await assertMetadataTableShape(client, 'inventix_sqlite_import_runs', [
    ['source_key', 'text', false],
    ['source_fingerprint', 'character', false],
    ['fingerprint_version', 'integer', false],
    ['source_path', 'text', false],
    ['status', 'text', false],
    ['source_counts', 'jsonb', false],
    ['imported_counts', 'jsonb', true],
    ['created_at', 'timestamp without time zone', false],
    ['completed_at', 'timestamp without time zone', true],
  ]);
  await assertMetadataTableShape(client, 'inventix_sqlite_sale_mapping', [
    ['source_key', 'text', false],
    ['source_sale_id', 'uuid', false],
    ['transaction_id', 'uuid', false],
  ]);
  return 'present';
}

async function createMetadataTables(client: Client): Promise<void> {
  await client.query(`CREATE TABLE IF NOT EXISTS public.inventix_sqlite_import_runs (
    source_key text PRIMARY KEY,
    source_fingerprint char(64) NOT NULL,
    fingerprint_version integer NOT NULL CHECK (fingerprint_version > 0),
    source_path text NOT NULL,
    status text NOT NULL CHECK (status IN ('running', 'complete')),
    source_counts jsonb NOT NULL,
    imported_counts jsonb,
    created_at timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
    completed_at timestamp,
    CONSTRAINT inventix_sqlite_import_runs_completion_check CHECK (
      (status = 'running' AND completed_at IS NULL AND imported_counts IS NULL)
      OR (status = 'complete' AND completed_at IS NOT NULL AND imported_counts IS NOT NULL)
    )
  )`);
  await client.query(`CREATE TABLE IF NOT EXISTS public.inventix_sqlite_sale_mapping (
    source_key text NOT NULL CONSTRAINT inventix_sqlite_sale_mapping_source_key_fkey REFERENCES public.inventix_sqlite_import_runs(source_key) ON DELETE RESTRICT,
    source_sale_id uuid NOT NULL,
    transaction_id uuid NOT NULL CONSTRAINT inventix_sqlite_sale_mapping_transaction_id_fkey REFERENCES public.sale_transactions(id) ON DELETE RESTRICT,
    CONSTRAINT inventix_sqlite_sale_mapping_pkey PRIMARY KEY (source_key, source_sale_id),
    CONSTRAINT inventix_sqlite_sale_mapping_transaction_id_key UNIQUE (transaction_id)
  )`);
  await inspectMetadata(client);
}

async function verifyMigrationHistory(client: Client): Promise<void> {
  const journal = JSON.parse(fs.readFileSync(MIGRATION_JOURNAL_PATH, 'utf8')) as {
    entries?: Array<{ when?: number }>;
  };
  assert(
    Array.isArray(journal.entries) &&
      journal.entries.length >= 2 &&
      journal.entries.every((entry) => Number.isSafeInteger(entry.when)),
    'Expected PostgreSQL migration journal is missing or has unexpected entries.'
  );
// Verify that the Drizzle migration tracking table exists in the correct schema.
  // `tableExists` always checks the `public` schema, but the actual table is
  // `drizzle.__drizzle_migrations`. We perform a direct existence check using
  // the fully‑qualified name.
  const migrationTableExistsResult = await client.query(
    "SELECT to_regclass($1) IS NOT NULL AS present",
    ["drizzle.__drizzle_migrations"]
  );
  const migrationTableExists = migrationTableExistsResult.rows[0]?.present === true;
  assert(migrationTableExists, 'PostgreSQL Drizzle migration tracking table is missing.');
  // Fetch the applied migration timestamps from the correct schema.
  const result = await client.query(
    'SELECT created_at::text AS created_at FROM drizzle.__drizzle_migrations ORDER BY created_at'
  );
  const applied = result.rows.map((row) => Number(row.created_at));
  const expected = journal.entries.map((entry) => entry.when as number).sort((a, b) => a - b);
  assert(
    JSON.stringify(applied) === JSON.stringify(expected),
    'Applied PostgreSQL migration history does not match the checked-in journal.'
  );
}

async function readBusinessCounts(client: Client): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  for (const table of BUSINESS_TABLES) {
    assert(
      await tableExists(client, table),
      `Required PostgreSQL business table is missing: ${table}.`
    );
    const result = await client.query(
      `SELECT COUNT(*)::text AS count FROM public.${quoteIdentifier(table)}`
    );
    counts[table] = Number(result.rows[0].count);
  }
  return counts;
}

async function lockBusinessTables(client: Client): Promise<void> {
  for (const table of [...BUSINESS_TABLES].sort()) {
    await client.query(`LOCK TABLE public.${quoteIdentifier(table)} IN SHARE ROW EXCLUSIVE MODE`);
  }
}

async function assertForeignKeysValidated(client: Client): Promise<void> {
  const result = await client.query(`
    SELECT COUNT(*)::text AS invalid_count
    FROM pg_constraint c
    JOIN pg_class t ON t.oid = c.conrelid
    JOIN pg_namespace n ON n.oid = t.relnamespace
    WHERE n.nspname = 'public' AND c.contype = 'f' AND NOT c.convalidated
  `);
  assert(
    Number(result.rows[0].invalid_count) === 0,
    'PostgreSQL contains unvalidated foreign-key constraints.'
  );
}

async function verifyAllImportedRows(
  client: Client,
  targetRows: Record<string, TargetRow[]>
): Promise<void> {
  for (const table of TARGET_INSERT_ORDER) await compareRows(client, table, targetRows[table]);
  const transactions = targetRows.sale_transactions;
  const items = targetRows.sale_items;
  const relation = await client.query(
    `
    SELECT COUNT(*)::text AS count
    FROM public.sale_transactions t
    JOIN public.sale_items i ON i.organization_id = t.organization_id AND i.transaction_id = t.id
    WHERE t.id = ANY($1::uuid[])
      AND t.total_price_in_minor_units = i.total_price_in_minor_units
  `,
    [transactions.map((row) => row.id)]
  );
  assert(
    Number(relation.rows[0].count) === items.length,
    'Historical sale transaction/item verification failed.'
  );
  await client.query('SET CONSTRAINTS ALL IMMEDIATE');
}

async function readCompletedImport(
  client: Client,
  snapshot: Snapshot,
  targetRows: Record<string, TargetRow[]>
): Promise<boolean> {
  const result = await client.query(
    'SELECT source_fingerprint, fingerprint_version, status, source_counts, imported_counts FROM public.inventix_sqlite_import_runs WHERE source_key = $1',
    [SOURCE_KEY]
  );
  if (result.rowCount === 0) return false;
  assert(result.rowCount === 1, 'Multiple import markers exist for this source.');
  const marker = result.rows[0];
  assert(
    marker.status === 'complete',
    'Import marker is not complete; refusing ambiguous recovery.'
  );
  assert(
    marker.source_fingerprint === snapshot.fingerprint &&
      Number(marker.fingerprint_version) === FINGERPRINT_VERSION,
    'Import marker belongs to a different source snapshot.'
  );
  assert(
    canonicalJson(marker.source_counts) === canonicalJson(snapshot.counts),
    'Import marker source counts do not match this snapshot.'
  );
  assert(
    canonicalJson(marker.imported_counts) === canonicalJson(snapshot.counts),
    'Import marker imported counts do not match this snapshot.'
  );
  const expectedMapping = buildSaleMappings(targetRows);
  const mappings = await client.query(
    'SELECT source_sale_id::text AS source_sale_id, transaction_id::text AS transaction_id FROM public.inventix_sqlite_sale_mapping WHERE source_key = $1 ORDER BY source_sale_id',
    [SOURCE_KEY]
  );
  assert(mappings.rowCount === expectedMapping.length, 'Import sale mapping count mismatch.');
  const actualMapping = new Map(
    mappings.rows.map((row) => [
      String(row.source_sale_id).toLowerCase(),
      String(row.transaction_id).toLowerCase(),
    ])
  );
  for (const mapping of expectedMapping)
    assert(
      actualMapping.get(mapping.sourceSaleId.toLowerCase()) === mapping.transactionId.toLowerCase(),
      'Import sale mapping does not match deterministic source mapping.'
    );
  await verifyAllImportedRows(client, targetRows);
  const counts = await readBusinessCounts(client);
  for (const table of TARGET_INSERT_ORDER)
    assert(
      counts[table] >= targetRows[table].length,
      `Completed import row count is inconsistent in ${table}.`
    );
  return true;
}

function buildSaleMappings(
  targetRows: Record<string, TargetRow[]>
): Array<{ sourceSaleId: string; transactionId: string }> {
  return targetRows.sale_items
    .map((item) => ({ sourceSaleId: String(item.id), transactionId: String(item.transaction_id) }))
    .sort((a, b) => a.sourceSaleId.localeCompare(b.sourceSaleId));
}

function insertColumns(table: string, rows: TargetRow[]): string[] {
  const columns = TARGET_COLUMNS[table];
  assert(
    columns && rows.every((row) => columns.every((column) => Object.hasOwn(row, column))),
    `Target insert mapping is incomplete for ${table}.`
  );
  return columns;
}

async function insertRows(client: Client, table: string, rows: TargetRow[]): Promise<void> {
  const columns = insertColumns(table, rows);
  const columnSql = columns.map(quoteIdentifier).join(', ');
  const placeholders = columns.map((_column, index) => `$${index + 1}`).join(', ');
  for (const row of rows) {
    const values = columns.map((column) => row[column]);
    await client.query(
      `INSERT INTO public.${quoteIdentifier(table)} (${columnSql}) VALUES (${placeholders})`,
      values
    );
  }
}

async function insertImportMarker(client: Client, snapshot: Snapshot): Promise<void> {
  await client.query(
    `INSERT INTO public.inventix_sqlite_import_runs
    (source_key, source_fingerprint, fingerprint_version, source_path, status, source_counts)
    VALUES ($1, $2, $3, $4, 'running', $5::jsonb)`,
    [
      SOURCE_KEY,
      snapshot.fingerprint,
      FINGERPRINT_VERSION,
      SOURCE_DISPLAY_PATH,
      JSON.stringify(snapshot.counts),
    ]
  );
}

async function insertSaleMappings(
  client: Client,
  targetRows: Record<string, TargetRow[]>
): Promise<void> {
  for (const mapping of buildSaleMappings(targetRows)) {
    await client.query(
      'INSERT INTO public.inventix_sqlite_sale_mapping (source_key, source_sale_id, transaction_id) VALUES ($1, $2, $3)',
      [SOURCE_KEY, mapping.sourceSaleId, mapping.transactionId]
    );
  }
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  return `{${Object.entries(value as Record<string, unknown>)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`)
    .join(',')}}`;
}

async function markImportComplete(client: Client, snapshot: Snapshot): Promise<void> {
  await client.query(
    `UPDATE public.inventix_sqlite_import_runs
    SET status = 'complete', imported_counts = $2::jsonb, completed_at = CURRENT_TIMESTAMP
    WHERE source_key = $1 AND status = 'running'`,
    [SOURCE_KEY, JSON.stringify(snapshot.counts)]
  );
  const check = await client.query(
    'SELECT status FROM public.inventix_sqlite_import_runs WHERE source_key = $1',
    [SOURCE_KEY]
  );
  assert(
    check.rowCount === 1 && check.rows[0].status === 'complete',
    'Successful import marker was not written.'
  );
}

function report(
  snapshot: Snapshot,
  targetRows: Record<string, TargetRow[]>,
  mode: 'dry-run' | 'execute',
  status: string,
  targetCounts: Record<string, number>
): void {
  const sales = targetRows.sale_items.map((item) => ({
    sourceSaleId: item.id,
    saleItemId: item.id,
    transactionId: item.transaction_id,
  }));
  console.info(
    JSON.stringify(
      {
        mode,
        status,
        source: SOURCE_DISPLAY_PATH,
        fingerprintVersion: FINGERPRINT_VERSION,
        sourceFingerprint: snapshot.fingerprint,
        sourceRows: snapshot.counts,
        targetBusinessRows: targetCounts,
        targetImportRows: Object.fromEntries(
          TARGET_INSERT_ORDER.map((table) => [table, targetRows[table].length])
        ),
        currencyAssumption: 'INR; SQLite has no organization currency field.',
        sales,
        inventoryAdjusted: 0,
        stockEventsReplayed: 0,
        credentialsPrinted: false,
      },
      null,
      2
    )
  );
}

async function run(): Promise<void> {
  currentStage = 'argument validation';
  const args = process.argv.slice(2);
  assert(
    args.length === 0 || (args.length === 1 && args[0] === '--execute'),
    'Usage: db:import-sqlite-to-postgres [--execute].'
  );
  const execute = args[0] === '--execute';
  currentStage = 'environment file loading';
  loadEnvironmentFiles();
  currentStage = 'DATABASE_URL validation';
  const databaseUrl = process.env.DATABASE_URL;
  assert(
    databaseUrl && /^postgres(?:ql)?:\/\//i.test(databaseUrl),
    'DATABASE_URL must be a PostgreSQL connection URL.'
  );

  currentStage = 'read-only SQLite snapshot validation';
  const snapshot = readSourceSnapshot();
  currentStage = 'deterministic target row mapping';
  const targetRows = buildTargetRows(snapshot);
  currentStage = 'PostgreSQL client initialization';
  const client = new Client({
    connectionString: databaseUrl,
    connectionTimeoutMillis: 5_000,
    application_name: 'inventix-sqlite-history-import',
  });
  let transactionOpen = false;
  try {
    currentStage = 'PostgreSQL connection';
    await client.connect();
    currentStage = 'PostgreSQL transaction setup';
    await client.query(execute ? 'BEGIN ISOLATION LEVEL SERIALIZABLE' : 'BEGIN READ ONLY');
    transactionOpen = true;
    await client.query("SET LOCAL DateStyle = 'ISO, YMD'");
    if (execute) {
      currentStage = 'PostgreSQL advisory lock';
      await client.query(`SELECT pg_advisory_xact_lock(${MIGRATION_ADVISORY_LOCK}::bigint)`);
    }
    currentStage = 'PostgreSQL migration history verification';
    await verifyMigrationHistory(client);
    currentStage = 'PostgreSQL foreign-key constraint verification';
    await assertForeignKeysValidated(client);
    if (execute) {
      currentStage = 'PostgreSQL business-table write lock';
      await lockBusinessTables(client);
    }

    currentStage = 'PostgreSQL business-table counts';
    const counts = await readBusinessCounts(client);
    currentStage = 'import metadata inspection';
    const metadataState = await inspectMetadata(client);
    let existingCompleted = false;
    if (metadataState === 'present') {
      currentStage = 'completed import marker and row verification';
      existingCompleted = await readCompletedImport(client, snapshot, targetRows);
    }

    if (existingCompleted) {
      if (execute) await client.query('COMMIT');
      else await client.query('ROLLBACK');
      transactionOpen = false;
      report(
        snapshot,
        targetRows,
        execute ? 'execute' : 'dry-run',
        'already imported and verified; no rows inserted',
        counts
      );
      return;
    }

    if (metadataState === 'present') {
      const markerCount = await client.query(
        'SELECT COUNT(*)::text AS count FROM public.inventix_sqlite_import_runs'
      );
      const mappingCount = await client.query(
        'SELECT COUNT(*)::text AS count FROM public.inventix_sqlite_sale_mapping'
      );
      assert(
        Number(markerCount.rows[0].count) === 0 && Number(mappingCount.rows[0].count) === 0,
        'Import metadata exists without a completed matching marker.'
      );
    }
    assert(
      Object.values(counts).every((count) => count === 0),
      'Target contains business records and has no matching completed import marker; refusing import.'
    );

    if (!execute) {
      currentStage = 'read-only preflight completion';
      await client.query('ROLLBACK');
      transactionOpen = false;
      report(
        snapshot,
        targetRows,
        'dry-run',
        `preflight passed; metadata tables ${metadataState === 'absent' ? 'would be created' : 'already exist empty'}; no writes performed`,
        counts
      );
      return;
    }

    if (metadataState === 'absent') {
      currentStage = 'transactional import metadata table creation';
      await createMetadataTables(client);
    }
    currentStage = 'transactional import marker creation';
    await insertImportMarker(client, snapshot);
    for (const table of TARGET_INSERT_ORDER) {
      currentStage = `transactional insert into ${table}`;
      await insertRows(client, table, targetRows[table]);
    }
    currentStage = 'imported field and sales relationship verification';
    await verifyAllImportedRows(client, targetRows);
    currentStage = 'sale source mapping insertion';
    await insertSaleMappings(client, targetRows);
    currentStage = 'sale source mapping count verification';
    const saleMappingCount = await client.query(
      'SELECT COUNT(*)::text AS count FROM public.inventix_sqlite_sale_mapping WHERE source_key = $1',
      [SOURCE_KEY]
    );
    assert(
      Number(saleMappingCount.rows[0].count) === snapshot.counts.sales,
      'Sale source mapping count does not match source sales.'
    );
    currentStage = 'post-import business-table count verification';
    const afterCounts = await readBusinessCounts(client);
    const expectedCounts: Record<string, number> = {
      users: snapshot.counts.users,
      organizations: snapshot.counts.organizations,
      organization_memberships: snapshot.counts.organization_memberships,
      locations: 0,
      organization_audit_events: snapshot.counts.organization_audit_events,
      products: snapshot.counts.products,
      inventory: snapshot.counts.inventory,
      suppliers: 0,
      purchase_orders: 0,
      purchase_order_items: 0,
      purchase_order_receipts: 0,
      purchase_order_receipt_items: 0,
      sale_transactions: snapshot.counts.sales,
      sale_items: snapshot.counts.sales,
      sale_idempotency_keys: 0,
      returns: 0,
      stock_events: snapshot.counts.stock_events,
      forecasts: 0,
      replenishments: 0,
    };
    assert(
      JSON.stringify(afterCounts) === JSON.stringify(expectedCounts),
      'Post-import business-table row counts do not match expected source counts.'
    );
    currentStage = 'successful import marker update';
    await markImportComplete(client, snapshot);
    currentStage = 'PostgreSQL transaction commit';
    await client.query('COMMIT');
    transactionOpen = false;
    report(snapshot, targetRows, 'execute', 'import committed and verified', afterCounts);
  } catch (error) {
    let transactionStatus = '';
    if (transactionOpen) {
      try {
        await client.query('ROLLBACK');
        transactionStatus = '; transaction rolled back';
      } catch {
        transactionStatus = '; transaction outcome could not be confirmed';
      }
      transactionOpen = false;
    }
    console.error(`${formatSafeDiagnostic(currentStage, error)}${transactionStatus}.`);
    process.exitCode = 1;
  } finally {
    await client.end().catch(() => undefined);
  }
}

if (require.main === module) {
  void run().catch((error: unknown) => {
    console.error(formatSafeDiagnostic(currentStage, error));
    process.exitCode = 1;
  });
}
