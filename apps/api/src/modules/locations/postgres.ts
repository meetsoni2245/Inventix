import { and, asc, eq, sql } from 'drizzle-orm';
import { db } from '../../db/postgres';
import * as schema from '../../db/schema.pg';
import type { PostgresDb } from '../auth/postgres';
import { ConflictError, NotFoundError } from '../../utils/errors';

export const DEFAULT_WAREHOUSE_NAME = 'Default Warehouse';
export const DEFAULT_WAREHOUSE_KIND: schema.LocationKind = 'warehouse';

export type PostgresQueryExecutor = Pick<PostgresDb, 'select' | 'insert' | 'update' | 'delete'>;

type LocationRow = typeof schema.locations.$inferSelect;

export type PostgresLocation = {
    id: string;
    organizationId: string;
    name: string;
    kind: schema.LocationKind;
    createdAt: string;
    updatedAt: string;
};

export interface CreatePostgresLocationInput {
    name: string;
    kind: schema.LocationKind;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function isUuid(value: string): boolean {
    return UUID_REGEX.test(value);
}

function isLocationKind(value: string): value is schema.LocationKind {
    return value === 'branch' || value === 'warehouse';
}

function toLocation(row: LocationRow): PostgresLocation {
    const kind: schema.LocationKind = isLocationKind(row.kind) ? row.kind : DEFAULT_WAREHOUSE_KIND;
    return {
        id: row.id,
        organizationId: row.organizationId,
        name: row.name,
        kind,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
    };
}

export async function listLocations(
    organizationId: string,
    executor: PostgresQueryExecutor = db
): Promise<PostgresLocation[]> {
    if (!isUuid(organizationId)) return [];
    const rows = await executor
        .select()
        .from(schema.locations)
        .where(eq(schema.locations.organizationId, organizationId))
        .orderBy(asc(schema.locations.createdAt), asc(schema.locations.id));
    return rows.map(toLocation);
}

export async function findLocationById(
    organizationId: string,
    id: string,
    executor: PostgresQueryExecutor = db
): Promise<PostgresLocation | undefined> {
    if (!isUuid(organizationId) || !isUuid(id)) return undefined;
    const [row] = await executor
        .select()
        .from(schema.locations)
        .where(and(eq(schema.locations.organizationId, organizationId), eq(schema.locations.id, id)));
    return row ? toLocation(row) : undefined;
}

export async function findDefaultWarehouse(
    organizationId: string,
    executor: PostgresQueryExecutor = db
): Promise<PostgresLocation | undefined> {
    if (!isUuid(organizationId)) return undefined;
    const [row] = await executor
        .select()
        .from(schema.locations)
        .where(eq(schema.locations.organizationId, organizationId))
        .orderBy(
            sql`CASE WHEN ${schema.locations.kind} = 'warehouse' THEN 0 ELSE 1 END`,
            asc(schema.locations.createdAt),
            asc(schema.locations.id)
        )
        .limit(1);
    return row ? toLocation(row) : undefined;
}

export async function createLocation(
    organizationId: string,
    input: CreatePostgresLocationInput,
    executor: PostgresQueryExecutor = db
): Promise<PostgresLocation> {
    if (!isUuid(organizationId)) {
        throw new NotFoundError('Organization not found');
    }
    const normalizedName = input.name.trim();
    if (!normalizedName) {
        throw new ConflictError('Location name cannot be empty');
    }
    const [row] = await executor
        .insert(schema.locations)
        .values({
            organizationId,
            name: normalizedName,
            kind: input.kind,
        })
        .returning();
    if (!row) {
        throw new Error('Created location could not be reloaded');
    }
    return toLocation(row);
}

export async function createDefaultWarehouse(
    organizationId: string,
    executor: PostgresQueryExecutor = db
): Promise<PostgresLocation> {
    return createLocation(
        organizationId,
        { name: DEFAULT_WAREHOUSE_NAME, kind: DEFAULT_WAREHOUSE_KIND },
        executor
    );
}

export async function ensureDefaultWarehouse(
    organizationId: string,
    executor: PostgresQueryExecutor = db
): Promise<PostgresLocation> {
    const existing = await findDefaultWarehouse(organizationId, executor);
    if (existing) return existing;

    // Lock the organization row before creating a fallback default warehouse so
    // concurrent first receipts on a legacy organization create only one row.
    const [organization] = await executor
        .select({ id: schema.organizations.id })
        .from(schema.organizations)
        .where(eq(schema.organizations.id, organizationId))
        .for('update');
    if (!organization) {
        throw new NotFoundError('Organization not found');
    }

    const rechecked = await findDefaultWarehouse(organizationId, executor);
    if (rechecked) return rechecked;

    return createDefaultWarehouse(organizationId, executor);
}

export function createPostgresLocationService(database: PostgresDb = db) {
    return {
        findAll: (organizationId: string) => listLocations(organizationId, database),
        findById: (organizationId: string, id: string) => findLocationById(organizationId, id, database),
        findDefaultWarehouse: (organizationId: string) => findDefaultWarehouse(organizationId, database),
        create: (organizationId: string, input: CreatePostgresLocationInput) =>
            createLocation(organizationId, input, database),
        ensureDefaultWarehouse: (organizationId: string) =>
            database.transaction((tx) => ensureDefaultWarehouse(organizationId, tx)),
    };
}

export type PostgresLocationService = ReturnType<typeof createPostgresLocationService>;
