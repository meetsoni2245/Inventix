import { randomUUID } from 'node:crypto';
import { and, asc, eq, inArray, or, sql } from 'drizzle-orm';
import { db } from '../../db/postgres';
import * as schema from '../../db/schema.pg';
import type { PostgresDb } from '../auth/postgres';
import { ensureDefaultWarehouse, findLocationById } from '../locations/postgres';
import {
    BadRequestError,
    ConflictError,
    NotFoundError,
    UnauthorizedError,
} from '../../utils/errors';
import type {
    CreatePurchaseOrderInput,
    PostgresReceivePurchaseOrderInput,
    PostgresUpdatePurchaseOrderInput,
} from './schema';

const MAX_PG_INTEGER = 2_147_483_647;
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type PostgresPurchaseOrderStatus =
    | 'draft'
    | 'pending'
    | 'partially_received'
    | 'received'
    | 'cancelled';

export type PostgresPurchaseOrderItem = {
    id: string;
    purchaseOrderId: string;
    productId: string;
    orderedQuantity: number;
    receivedQuantity: number;
    acceptedQuantity: number;
    rejectedQuantity: number;
    unitPriceInCents: number;
    totalPriceInCents: number;
    createdAt: string;
    updatedAt: string;
};

export type PostgresPurchaseOrder = {
    id: string;
    organizationId: string;
    supplierId: string;
    productId: string;
    poNumber: string;
    currencyCode: string;
    subtotalInCents: number;
    quantity: number;
    unitPriceInCents: number;
    totalPriceInCents: number;
    status: PostgresPurchaseOrderStatus;
    orderedAt: string;
    expectedAt: string | null;
    createdAt: string;
    updatedAt: string;
    items: PostgresPurchaseOrderItem[];
};

type PurchaseOrderRow = typeof schema.purchaseOrders.$inferSelect;
type PurchaseOrderItemRow = typeof schema.purchaseOrderItems.$inferSelect;

function isUuid(value: string): boolean {
    return UUID_REGEX.test(value);
}

function assertPgInteger(value: number, label: string): void {
    if (!Number.isSafeInteger(value) || value < 0 || value > MAX_PG_INTEGER) {
        throw new BadRequestError(`${label} is outside the supported range`);
    }
}

function parseTimestamp(value: string, fieldName: string): Date {
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) {
        throw new BadRequestError(`Invalid timestamp for '${fieldName}'`);
    }
    return parsed;
}

function isPgErrorCode(error: unknown, code: string): boolean {
    let current = error;
    for (let depth = 0; depth < 4 && typeof current === 'object' && current !== null; depth += 1) {
        if ('code' in current && current.code === code) {
            return true;
        }
        current = 'cause' in current ? current.cause : undefined;
    }
    return false;
}

function mapPurchaseOrderConstraintError(error: unknown, action: 'create' | 'update' | 'receive' | 'delete'): never {
    if (isPgErrorCode(error, '23505')) {
        if (action === 'receive') {
            throw new ConflictError('Duplicate delivery number or concurrent receipt conflict');
        }
        throw new ConflictError('Purchase order conflicts with an existing record');
    }
    if (isPgErrorCode(error, '23503') || isPgErrorCode(error, '23514')) {
        if (action === 'delete') {
            throw new ConflictError('Purchase order has recorded receipts and cannot be deleted');
        }
        throw new ConflictError('Purchase order operation violates a database constraint');
    }
    throw error;
}

function toPurchaseOrderStatus(value: string): PostgresPurchaseOrderStatus {
    if (
        value === 'draft' ||
        value === 'pending' ||
        value === 'partially_received' ||
        value === 'received' ||
        value === 'cancelled'
    ) {
        return value;
    }
    throw new Error(`Invalid purchase order status '${value}'`);
}

function toPurchaseOrderItem(row: PurchaseOrderItemRow): PostgresPurchaseOrderItem {
    return {
        id: row.id,
        purchaseOrderId: row.purchaseOrderId,
        productId: row.productId,
        orderedQuantity: row.orderedQuantity,
        receivedQuantity: row.receivedQuantity,
        acceptedQuantity: row.acceptedQuantity,
        rejectedQuantity: row.rejectedQuantity,
        unitPriceInCents: row.unitPriceInMinorUnits,
        totalPriceInCents: row.totalPriceInMinorUnits,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
    };
}

function toPurchaseOrder(
    row: PurchaseOrderRow,
    items: PurchaseOrderItemRow[]
): PostgresPurchaseOrder {
    return {
        id: row.id,
        organizationId: row.organizationId,
        supplierId: row.supplierId,
        productId: row.productId,
        poNumber: row.poNumber,
        currencyCode: row.currencyCode,
        subtotalInCents: row.subtotalInMinorUnits,
        quantity: row.quantity,
        unitPriceInCents: row.unitPriceInMinorUnits,
        totalPriceInCents: row.totalPriceInMinorUnits,
        status: toPurchaseOrderStatus(row.status),
        orderedAt: row.orderedAt.toISOString(),
        expectedAt: row.expectedAt ? row.expectedAt.toISOString() : null,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
        items: items.map(toPurchaseOrderItem),
    };
}

export function createPostgresPurchaseOrderService(database: PostgresDb = db) {
    type Executor = Pick<PostgresDb, 'select'>;

    async function hydrateOrders(
        organizationId: string,
        orders: PurchaseOrderRow[],
        executor: Executor = database
    ): Promise<PostgresPurchaseOrder[]> {
        if (orders.length === 0) return [];
        const orderIds = orders.map((order) => order.id);
        const items = await executor
            .select()
            .from(schema.purchaseOrderItems)
            .where(
                and(
                    eq(schema.purchaseOrderItems.organizationId, organizationId),
                    inArray(schema.purchaseOrderItems.purchaseOrderId, orderIds)
                )
            )
            .orderBy(asc(schema.purchaseOrderItems.createdAt), asc(schema.purchaseOrderItems.id));

        const itemsByOrderId = new Map<string, PurchaseOrderItemRow[]>();
        for (const item of items) {
            const existing = itemsByOrderId.get(item.purchaseOrderId);
            if (existing) {
                existing.push(item);
            } else {
                itemsByOrderId.set(item.purchaseOrderId, [item]);
            }
        }

        return orders.map((order) => toPurchaseOrder(order, itemsByOrderId.get(order.id) ?? []));
    }

    async function findAll(organizationId: string): Promise<PostgresPurchaseOrder[]> {
        if (!isUuid(organizationId)) return [];
        const rows = await database
            .select()
            .from(schema.purchaseOrders)
            .where(eq(schema.purchaseOrders.organizationId, organizationId))
            .orderBy(asc(schema.purchaseOrders.createdAt), asc(schema.purchaseOrders.id));
        return hydrateOrders(organizationId, rows);
    }

    async function findById(
        organizationId: string,
        id: string
    ): Promise<PostgresPurchaseOrder | undefined> {
        if (!isUuid(organizationId) || !isUuid(id)) return undefined;
        const [row] = await database
            .select()
            .from(schema.purchaseOrders)
            .where(
                and(
                    eq(schema.purchaseOrders.organizationId, organizationId),
                    eq(schema.purchaseOrders.id, id)
                )
            );
        if (!row) return undefined;
        const [hydrated] = await hydrateOrders(organizationId, [row]);
        return hydrated;
    }

    async function findBySupplierId(
        organizationId: string,
        supplierId: string
    ): Promise<PostgresPurchaseOrder[]> {
        if (!isUuid(organizationId) || !isUuid(supplierId)) return [];
        const rows = await database
            .select()
            .from(schema.purchaseOrders)
            .where(
                and(
                    eq(schema.purchaseOrders.organizationId, organizationId),
                    eq(schema.purchaseOrders.supplierId, supplierId)
                )
            )
            .orderBy(asc(schema.purchaseOrders.createdAt), asc(schema.purchaseOrders.id));
        return hydrateOrders(organizationId, rows);
    }

    async function findByProductId(
        organizationId: string,
        productId: string
    ): Promise<PostgresPurchaseOrder[]> {
        if (!isUuid(organizationId) || !isUuid(productId)) return [];
        const matchingItemOrderIds = await database
            .selectDistinct({ purchaseOrderId: schema.purchaseOrderItems.purchaseOrderId })
            .from(schema.purchaseOrderItems)
            .where(
                and(
                    eq(schema.purchaseOrderItems.organizationId, organizationId),
                    eq(schema.purchaseOrderItems.productId, productId)
                )
            );
        const matchedIds = matchingItemOrderIds.map((entry) => entry.purchaseOrderId);
        const filter =
            matchedIds.length > 0
                ? or(
                    eq(schema.purchaseOrders.productId, productId),
                    inArray(schema.purchaseOrders.id, matchedIds)
                )
                : eq(schema.purchaseOrders.productId, productId);

        const rows = await database
            .select()
            .from(schema.purchaseOrders)
            .where(and(eq(schema.purchaseOrders.organizationId, organizationId), filter))
            .orderBy(asc(schema.purchaseOrders.createdAt), asc(schema.purchaseOrders.id));
        return hydrateOrders(organizationId, rows);
    }

    async function create(
        organizationId: string,
        input: CreatePurchaseOrderInput
    ): Promise<PostgresPurchaseOrder> {
        if (!isUuid(organizationId)) {
            throw new NotFoundError('Organization not found');
        }
        if (input.status === 'received' || input.status === 'partially_received') {
            throw new ConflictError('A new purchase order cannot already be received');
        }

        const orderedAt = input.orderedAt !== undefined ? parseTimestamp(input.orderedAt, 'orderedAt') : undefined;
        const expectedAt =
            input.expectedAt !== undefined ? parseTimestamp(input.expectedAt, 'expectedAt') : undefined;

        let subtotalInMinorUnits = 0;
        const normalizedItems = input.items.map((item) => {
            assertPgInteger(item.orderedQuantity, 'Purchase order item quantity');
            assertPgInteger(item.unitPriceInCents, 'Purchase order item unit price');
            const totalPriceInMinorUnits = item.orderedQuantity * item.unitPriceInCents;
            assertPgInteger(totalPriceInMinorUnits, 'Purchase order item total');
            subtotalInMinorUnits += totalPriceInMinorUnits;
            assertPgInteger(subtotalInMinorUnits, 'Purchase order subtotal');
            return {
                ...item,
                totalPriceInMinorUnits,
            };
        });

        const firstItem = normalizedItems[0];
        if (!firstItem) {
            throw new BadRequestError('At least one purchase order item is required');
        }

        try {
            return await database.transaction(async (tx) => {
                const [supplier] = await tx
                    .select({ id: schema.suppliers.id })
                    .from(schema.suppliers)
                    .where(
                        and(
                            eq(schema.suppliers.organizationId, organizationId),
                            eq(schema.suppliers.id, input.supplierId)
                        )
                    );
                if (!supplier) {
                    throw new NotFoundError('Supplier not found');
                }

                const requestedProductIds = normalizedItems.map((item) => item.productId);
                const ownedProducts = await tx
                    .select({ id: schema.products.id })
                    .from(schema.products)
                    .where(
                        and(
                            eq(schema.products.organizationId, organizationId),
                            inArray(schema.products.id, requestedProductIds)
                        )
                    );
                const ownedProductIds = new Set(ownedProducts.map((product) => product.id));
                for (const item of normalizedItems) {
                    if (!ownedProductIds.has(item.productId)) {
                        throw new NotFoundError('Product not found');
                    }
                }

                const [createdOrder] = await tx
                    .insert(schema.purchaseOrders)
                    .values({
                        organizationId,
                        supplierId: input.supplierId,
                        productId: firstItem.productId,
                        poNumber: `PO-${randomUUID().replaceAll('-', '').toUpperCase()}`,
                        currencyCode: 'INR',
                        subtotalInMinorUnits,
                        quantity: firstItem.orderedQuantity,
                        unitPriceInMinorUnits: firstItem.unitPriceInCents,
                        totalPriceInMinorUnits: subtotalInMinorUnits,
                        status: input.status ?? 'draft',
                        ...(orderedAt && { orderedAt }),
                        ...(expectedAt !== undefined && { expectedAt }),
                    })
                    .returning();
                if (!createdOrder) {
                    throw new ConflictError('Purchase order could not be created');
                }

                const insertedItems = await tx
                    .insert(schema.purchaseOrderItems)
                    .values(
                        normalizedItems.map((item) => ({
                            organizationId,
                            purchaseOrderId: createdOrder.id,
                            productId: item.productId,
                            orderedQuantity: item.orderedQuantity,
                            unitPriceInMinorUnits: item.unitPriceInCents,
                            totalPriceInMinorUnits: item.totalPriceInMinorUnits,
                        }))
                    )
                    .returning();

                insertedItems.sort(
                    (left, right) =>
                        left.createdAt.getTime() - right.createdAt.getTime() || left.id.localeCompare(right.id)
                );
                return toPurchaseOrder(createdOrder, insertedItems);
            });
        } catch (error) {
            return mapPurchaseOrderConstraintError(error, 'create');
        }
    }

    async function update(
        organizationId: string,
        id: string,
        input: PostgresUpdatePurchaseOrderInput
    ): Promise<PostgresPurchaseOrder> {
        if (!isUuid(organizationId) || !isUuid(id)) {
            throw new NotFoundError('Purchase order not found');
        }

        const parsedExpectedAt =
            input.expectedAt === undefined
                ? undefined
                : input.expectedAt === null
                    ? null
                    : parseTimestamp(input.expectedAt, 'expectedAt');

        try {
            return await database.transaction(async (tx) => {
                const [existing] = await tx
                    .select()
                    .from(schema.purchaseOrders)
                    .where(
                        and(
                            eq(schema.purchaseOrders.organizationId, organizationId),
                            eq(schema.purchaseOrders.id, id)
                        )
                    )
                    .for('update');
                if (!existing) {
                    throw new NotFoundError('Purchase order not found');
                }

                if (
                    existing.status === 'received' ||
                    existing.status === 'partially_received' ||
                    existing.status === 'cancelled'
                ) {
                    throw new ConflictError(
                        `Purchase order with ID '${id}' cannot be modified while '${existing.status}'`
                    );
                }
                if (input.status === 'received' || input.status === 'partially_received') {
                    throw new ConflictError(`Cannot update purchase order status to '${input.status}'`);
                }
                if (existing.status === 'pending' && input.status === 'draft') {
                    throw new ConflictError("Cannot revert a 'pending' purchase order to 'draft'");
                }

                if (input.supplierId !== undefined) {
                    const [supplier] = await tx
                        .select({ id: schema.suppliers.id })
                        .from(schema.suppliers)
                        .where(
                            and(
                                eq(schema.suppliers.organizationId, organizationId),
                                eq(schema.suppliers.id, input.supplierId)
                            )
                        );
                    if (!supplier) {
                        throw new NotFoundError('Supplier not found');
                    }
                }

                if (input.productId !== undefined) {
                    const [product] = await tx
                        .select({ id: schema.products.id })
                        .from(schema.products)
                        .where(
                            and(
                                eq(schema.products.organizationId, organizationId),
                                eq(schema.products.id, input.productId)
                            )
                        );
                    if (!product) {
                        throw new NotFoundError('Product not found');
                    }
                }

                const finalQuantity = input.quantity ?? existing.quantity;
                const finalUnitPrice = input.unitPriceInCents ?? existing.unitPriceInMinorUnits;
                assertPgInteger(finalQuantity, 'Purchase order quantity');
                assertPgInteger(finalUnitPrice, 'Purchase order unit price');
                const expectedTotal = finalQuantity * finalUnitPrice;
                assertPgInteger(expectedTotal, 'Purchase order total');

                if (input.totalPriceInCents !== undefined) {
                    if (input.totalPriceInCents !== expectedTotal) {
                        throw new ConflictError(
                            `Purchase order total (${input.totalPriceInCents}) must equal quantity × unit price (${expectedTotal})`
                        );
                    }
                } else if (input.quantity !== undefined || input.unitPriceInCents !== undefined) {
                    throw new ConflictError(
                        'Cannot update quantity or unit price without a matching totalPriceInCents'
                    );
                }

                const updates: Partial<typeof schema.purchaseOrders.$inferInsert> = {
                    updatedAt: new Date(),
                };
                if (input.supplierId !== undefined) updates.supplierId = input.supplierId;
                if (input.productId !== undefined) updates.productId = input.productId;
                if (input.quantity !== undefined) updates.quantity = input.quantity;
                if (input.unitPriceInCents !== undefined) {
                    updates.unitPriceInMinorUnits = input.unitPriceInCents;
                }
                if (input.totalPriceInCents !== undefined) {
                    updates.totalPriceInMinorUnits = input.totalPriceInCents;
                }
                if (input.status !== undefined) updates.status = input.status;
                if (parsedExpectedAt !== undefined) updates.expectedAt = parsedExpectedAt;

                const [updated] = await tx
                    .update(schema.purchaseOrders)
                    .set(updates)
                    .where(
                        and(
                            eq(schema.purchaseOrders.organizationId, organizationId),
                            eq(schema.purchaseOrders.id, id)
                        )
                    )
                    .returning();
                if (!updated) {
                    throw new NotFoundError('Purchase order not found');
                }

                const [hydrated] = await hydrateOrders(organizationId, [updated], tx);
                if (!hydrated) {
                    throw new NotFoundError('Purchase order not found');
                }
                return hydrated;
            });
        } catch (error) {
            return mapPurchaseOrderConstraintError(error, 'update');
        }
    }

    async function receive(
        organizationId: string,
        id: string,
        receivedByUserId: string,
        receipt?: PostgresReceivePurchaseOrderInput
    ): Promise<PostgresPurchaseOrder> {
        if (!isUuid(organizationId) || !isUuid(id)) {
            throw new NotFoundError('Purchase order not found');
        }
        if (!isUuid(receivedByUserId)) {
            throw new UnauthorizedError('Authentication required');
        }

        try {
            return await database.transaction(async (tx) => {
                const [purchaseOrder] = await tx
                    .select()
                    .from(schema.purchaseOrders)
                    .where(
                        and(
                            eq(schema.purchaseOrders.organizationId, organizationId),
                            eq(schema.purchaseOrders.id, id)
                        )
                    )
                    .for('update');
                if (!purchaseOrder) {
                    throw new NotFoundError('Purchase order not found');
                }
                if (
                    purchaseOrder.status !== 'pending' &&
                    purchaseOrder.status !== 'partially_received'
                ) {
                    throw new ConflictError(`Purchase order with ID '${id}' is not receivable`);
                }

                const orderItems = await tx
                    .select()
                    .from(schema.purchaseOrderItems)
                    .where(
                        and(
                            eq(schema.purchaseOrderItems.organizationId, organizationId),
                            eq(schema.purchaseOrderItems.purchaseOrderId, id)
                        )
                    )
                    .orderBy(asc(schema.purchaseOrderItems.id))
                    .for('update');

                const orderItemsById = new Map(orderItems.map((item) => [item.id, item]));
                const requestedLines =
                    receipt?.items ??
                    orderItems
                        .filter((item) => item.orderedQuantity - item.receivedQuantity > 0)
                        .map((item) => ({
                            purchaseOrderItemId: item.id,
                            acceptedQuantity: item.orderedQuantity - item.receivedQuantity,
                            rejectedQuantity: 0,
                        }));

                if (requestedLines.length === 0) {
                    throw new ConflictError('Purchase order has no remaining items to receive');
                }

                const validatedLines: Array<{
                    item: PurchaseOrderItemRow;
                    acceptedQuantity: number;
                    rejectedQuantity: number;
                    receivedNow: number;
                }> = [];
                let totalReceivedQuantity = 0;
                let totalAcceptedQuantity = 0;
                let totalRejectedQuantity = 0;
                const acceptedByProduct = new Map<string, number>();

                for (const line of requestedLines) {
                    const item = orderItemsById.get(line.purchaseOrderItemId);
                    if (!item) {
                        throw new NotFoundError('Purchase order item not found');
                    }
                    const receivedNow = line.acceptedQuantity + line.rejectedQuantity;
                    if (receivedNow <= 0) {
                        throw new BadRequestError('At least one received or rejected unit is required');
                    }
                    const remaining = item.orderedQuantity - item.receivedQuantity;
                    if (receivedNow > remaining) {
                        throw new ConflictError('Received quantity exceeds the outstanding order quantity');
                    }

                    totalReceivedQuantity += receivedNow;
                    totalAcceptedQuantity += line.acceptedQuantity;
                    totalRejectedQuantity += line.rejectedQuantity;
                    assertPgInteger(totalReceivedQuantity, 'Receipt total received quantity');
                    assertPgInteger(totalAcceptedQuantity, 'Receipt accepted quantity');
                    assertPgInteger(totalRejectedQuantity, 'Receipt rejected quantity');

                    if (line.acceptedQuantity > 0) {
                        const productAccepted =
                            (acceptedByProduct.get(item.productId) ?? 0) + line.acceptedQuantity;
                        assertPgInteger(productAccepted, 'Accepted product quantity');
                        acceptedByProduct.set(item.productId, productAccepted);
                    }

                    validatedLines.push({
                        item,
                        acceptedQuantity: line.acceptedQuantity,
                        rejectedQuantity: line.rejectedQuantity,
                        receivedNow,
                    });
                }

                const resolvedLocation = receipt?.locationId
                    ? await findLocationById(organizationId, receipt.locationId, tx)
                    : await ensureDefaultWarehouse(organizationId, tx);
                if (!resolvedLocation) {
                    throw new NotFoundError('Location not found');
                }

                let deliveryNumber: number;
                if (receipt?.deliveryNumber !== undefined) {
                    const [existingReceipt] = await tx
                        .select({ id: schema.purchaseOrderReceipts.id })
                        .from(schema.purchaseOrderReceipts)
                        .where(
                            and(
                                eq(schema.purchaseOrderReceipts.organizationId, organizationId),
                                eq(schema.purchaseOrderReceipts.purchaseOrderId, id),
                                eq(schema.purchaseOrderReceipts.deliveryNumber, receipt.deliveryNumber)
                            )
                        );
                    if (existingReceipt) {
                        throw new ConflictError(
                            `Delivery number ${receipt.deliveryNumber} has already been recorded for this purchase order`
                        );
                    }
                    deliveryNumber = receipt.deliveryNumber;
                } else {
                    const [maxRow] = await tx
                        .select({
                            maxDelivery: sql<number>`COALESCE(MAX(${schema.purchaseOrderReceipts.deliveryNumber}), 0)::int`,
                        })
                        .from(schema.purchaseOrderReceipts)
                        .where(
                            and(
                                eq(schema.purchaseOrderReceipts.organizationId, organizationId),
                                eq(schema.purchaseOrderReceipts.purchaseOrderId, id)
                            )
                        );
                    const nextDelivery = (maxRow?.maxDelivery ?? 0) + 1;
                    assertPgInteger(nextDelivery, 'Delivery number');
                    deliveryNumber = nextDelivery;
                }

                const sortedProductIds = [...new Set(validatedLines.map((line) => line.item.productId))].sort(
                    (left, right) => left.localeCompare(right)
                );
                const lockedInventoryByProduct = new Map<string, { id: string; quantity: number }>();

                for (const productId of sortedProductIds) {
                    const [stock] = await tx
                        .select({
                            id: schema.inventory.id,
                            quantity: schema.inventory.quantity,
                        })
                        .from(schema.inventory)
                        .innerJoin(
                            schema.products,
                            and(
                                eq(schema.products.id, schema.inventory.productId),
                                eq(schema.products.organizationId, schema.inventory.organizationId)
                            )
                        )
                        .where(
                            and(
                                eq(schema.inventory.organizationId, organizationId),
                                eq(schema.inventory.productId, productId)
                            )
                        )
                        .for('update', { of: schema.inventory });

                    if (!stock) {
                        throw new NotFoundError(`Inventory for product '${productId}' not found`);
                    }
                    const delta = acceptedByProduct.get(productId) ?? 0;
                    assertPgInteger(stock.quantity + delta, 'Updated inventory quantity');
                    lockedInventoryByProduct.set(productId, stock);
                }

                const now = new Date();
                const [createdReceipt] = await tx
                    .insert(schema.purchaseOrderReceipts)
                    .values({
                        organizationId,
                        purchaseOrderId: id,
                        locationId: resolvedLocation.id,
                        receivedAt: now,
                        receivedByUserId,
                        deliveryNumber,
                        totalReceivedQuantity,
                        acceptedQuantity: totalAcceptedQuantity,
                        rejectedQuantity: totalRejectedQuantity,
                    })
                    .returning();
                if (!createdReceipt) {
                    throw new ConflictError('Purchase order receipt could not be created');
                }

                await tx.insert(schema.purchaseOrderReceiptItems).values(
                    validatedLines.map((line) => ({
                        organizationId,
                        receiptId: createdReceipt.id,
                        purchaseOrderItemId: line.item.id,
                        receivedQuantity: line.receivedNow,
                        acceptedQuantity: line.acceptedQuantity,
                        rejectedQuantity: line.rejectedQuantity,
                        unitPriceInMinorUnits: line.item.unitPriceInMinorUnits,
                    }))
                );

                for (const line of validatedLines) {
                    if (line.acceptedQuantity > 0) {
                        const stock = lockedInventoryByProduct.get(line.item.productId);
                        if (!stock) {
                            throw new NotFoundError(`Inventory for product '${line.item.productId}' not found`);
                        }
                        const nextQuantity = stock.quantity + line.acceptedQuantity;
                        const [updatedStock] = await tx
                            .update(schema.inventory)
                            .set({ quantity: nextQuantity, updatedAt: now })
                            .where(
                                and(
                                    eq(schema.inventory.id, stock.id),
                                    eq(schema.inventory.organizationId, organizationId)
                                )
                            )
                            .returning({ id: schema.inventory.id });
                        if (!updatedStock) {
                            throw new ConflictError('Inventory could not be updated');
                        }
                        stock.quantity = nextQuantity;

                        await tx.insert(schema.stockEvents).values({
                            organizationId,
                            productId: line.item.productId,
                            eventType: 'STOCK_IN',
                            quantity: line.acceptedQuantity,
                            reason: `Purchase order ${purchaseOrder.poNumber} received (delivery #${deliveryNumber})`,
                        });
                    }

                    const [updatedItem] = await tx
                        .update(schema.purchaseOrderItems)
                        .set({
                            receivedQuantity: line.item.receivedQuantity + line.receivedNow,
                            acceptedQuantity: line.item.acceptedQuantity + line.acceptedQuantity,
                            rejectedQuantity: line.item.rejectedQuantity + line.rejectedQuantity,
                            updatedAt: now,
                        })
                        .where(
                            and(
                                eq(schema.purchaseOrderItems.organizationId, organizationId),
                                eq(schema.purchaseOrderItems.id, line.item.id)
                            )
                        )
                        .returning();
                    if (!updatedItem) {
                        throw new ConflictError('Purchase order item could not be updated');
                    }
                }

                const refreshedItems = await tx
                    .select()
                    .from(schema.purchaseOrderItems)
                    .where(
                        and(
                            eq(schema.purchaseOrderItems.organizationId, organizationId),
                            eq(schema.purchaseOrderItems.purchaseOrderId, id)
                        )
                    )
                    .orderBy(asc(schema.purchaseOrderItems.createdAt), asc(schema.purchaseOrderItems.id));

                const complete = refreshedItems.every(
                    (item) => item.receivedQuantity === item.orderedQuantity
                );
                const anyReceived = refreshedItems.some((item) => item.receivedQuantity > 0);
                const nextStatus: PostgresPurchaseOrderStatus = complete
                    ? 'received'
                    : anyReceived
                        ? 'partially_received'
                        : 'pending';

                const [updatedOrder] = await tx
                    .update(schema.purchaseOrders)
                    .set({ status: nextStatus, updatedAt: now })
                    .where(
                        and(
                            eq(schema.purchaseOrders.organizationId, organizationId),
                            eq(schema.purchaseOrders.id, id)
                        )
                    )
                    .returning();
                if (!updatedOrder) {
                    throw new ConflictError('Purchase order could not be updated');
                }

                return toPurchaseOrder(updatedOrder, refreshedItems);
            });
        } catch (error) {
            return mapPurchaseOrderConstraintError(error, 'receive');
        }
    }

    async function remove(
        organizationId: string,
        id: string
    ): Promise<PostgresPurchaseOrder | undefined> {
        if (!isUuid(organizationId) || !isUuid(id)) return undefined;

        try {
            return await database.transaction(async (tx) => {
                const [existing] = await tx
                    .select()
                    .from(schema.purchaseOrders)
                    .where(
                        and(
                            eq(schema.purchaseOrders.organizationId, organizationId),
                            eq(schema.purchaseOrders.id, id)
                        )
                    )
                    .for('update');
                if (!existing) return undefined;

                if (existing.status === 'received' || existing.status === 'partially_received') {
                    throw new ConflictError(
                        `Purchase order with ID '${id}' cannot be deleted while '${existing.status}'`
                    );
                }

                const items = await tx
                    .select()
                    .from(schema.purchaseOrderItems)
                    .where(
                        and(
                            eq(schema.purchaseOrderItems.organizationId, organizationId),
                            eq(schema.purchaseOrderItems.purchaseOrderId, id)
                        )
                    )
                    .orderBy(asc(schema.purchaseOrderItems.createdAt), asc(schema.purchaseOrderItems.id));

                const [deleted] = await tx
                    .delete(schema.purchaseOrders)
                    .where(
                        and(
                            eq(schema.purchaseOrders.organizationId, organizationId),
                            eq(schema.purchaseOrders.id, id)
                        )
                    )
                    .returning();
                if (!deleted) return undefined;

                return toPurchaseOrder(deleted, items);
            });
        } catch (error) {
            return mapPurchaseOrderConstraintError(error, 'delete');
        }
    }

    return {
        findAll,
        findById,
        findBySupplierId,
        findByProductId,
        create,
        update,
        receive,
        remove,
    };
}

export type PostgresPurchaseOrderService = ReturnType<typeof createPostgresPurchaseOrderService>;
