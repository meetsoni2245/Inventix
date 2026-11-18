import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import { after, afterEach, describe, it } from 'node:test';
import { and, eq, inArray } from 'drizzle-orm';
import jwt from 'jsonwebtoken';
import { createApp } from '../../app-factory';
import { env } from '../../config/env';
import { closePostgresPool, db } from '../../db/postgres';
import * as schema from '../../db/schema.pg';
import postgresRouter from '../../routes/postgres';
import { ConflictError, NotFoundError } from '../../utils/errors';
import { createDefaultWarehouse, createLocation } from '../locations/postgres';
import { createPostgresOrganizationOnboardingService } from '../organizations/postgres';
import {
    createPostgresPurchaseOrderService,
    type PostgresPurchaseOrder,
} from '../purchase-orders/postgres';

describe('PostgreSQL purchase orders integration', () => {
    const poService = createPostgresPurchaseOrderService(db);
    const onboardingService = createPostgresOrganizationOnboardingService(db);

    const createdOrganizationIds: string[] = [];
    const createdUserIds: string[] = [];

    async function startTestServer(): Promise<{ baseUrl: string; close: () => Promise<void> }> {
        const app = createApp({
            apiRouter: postgresRouter,
            corsOrigin: 'http://localhost:5173',
        });
        const server: Server = await new Promise((resolve) => {
            const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
        });
        const address = server.address();
        if (!address || typeof address === 'string') {
            throw new Error('Failed to bind ephemeral integration test server');
        }
        return {
            baseUrl: `http://127.0.0.1:${address.port}`,
            close: () =>
                new Promise((resolve, reject) => {
                    server.close((error) => (error ? reject(error) : resolve()));
                }),
        };
    }

    function signUserToken(user: { id: string; email: string; role: string }): string {
        return jwt.sign({ sub: user.id, email: user.email, role: user.role }, env.JWT_SECRET, {
            algorithm: 'HS256',
            expiresIn: '1h',
        });
    }

    async function createTestUser(options?: { role?: 'admin' | 'user'; isActive?: boolean }) {
        const id = randomUUID();
        createdUserIds.push(id);
        const [user] = await db
            .insert(schema.users)
            .values({
                id,
                name: `PO User ${id.slice(0, 8)}`,
                email: `po-pg-test-${id}@example.test`,
                passwordHash: '$2b$10$test.only.placeholder.hash.value.for.integration',
                role: options?.role ?? 'user',
                isActive: options?.isActive ?? true,
            })
            .returning();
        assert.ok(user);
        return user;
    }

    async function createOrganizationFixture(namePrefix = 'PO Org') {
        const owner = await createTestUser({ role: 'admin', isActive: true });
        const createdOrg = await onboardingService.create(owner.id, {
            name: `${namePrefix} ${randomUUID().slice(0, 8)}`,
        });
        createdOrganizationIds.push(createdOrg.id);
        const locations = await db
            .select()
            .from(schema.locations)
            .where(eq(schema.locations.organizationId, createdOrg.id));
        assert.equal(locations.length, 1);
        return {
            organizationId: createdOrg.id,
            owner,
            defaultLocation: locations[0]!,
        };
    }

    async function addMember(
        organizationId: string,
        role: 'Owner' | 'Manager' | 'Staff'
    ) {
        const user = await createTestUser({ role: 'user', isActive: true });
        await db.insert(schema.organizationMemberships).values({
            organizationId,
            userId: user.id,
            role,
            status: 'active',
        });
        return user;
    }

    async function createSupplier(organizationId: string, name = 'Supplier 1') {
        const [supplier] = await db
            .insert(schema.suppliers)
            .values({
                organizationId,
                name,
                email: `${randomUUID()}@supplier.test`,
            })
            .returning();
        assert.ok(supplier);
        return supplier;
    }

    async function createProductWithInventory(
        organizationId: string,
        options?: { name?: string; unitPriceInMinorUnits?: number; initialQuantity?: number; skipInventory?: boolean }
    ) {
        const sku = `SKU-${randomUUID().slice(0, 12)}`;
        const [product] = await db
            .insert(schema.products)
            .values({
                organizationId,
                name: options?.name ?? `Product ${sku}`,
                sku,
                unitPriceInMinorUnits: options?.unitPriceInMinorUnits ?? 1250,
            })
            .returning();
        assert.ok(product);

        if (!options?.skipInventory) {
            await db.insert(schema.inventory).values({
                organizationId,
                productId: product.id,
                quantity: options?.initialQuantity ?? 10,
                reservedQuantity: 0,
                reorderLevel: 2,
            });
        }
        return product;
    }

    afterEach(async () => {
        const orgIds = createdOrganizationIds.splice(0);
        const userIds = createdUserIds.splice(0);

        if (orgIds.length > 0) {
            await db
                .delete(schema.purchaseOrderReceiptItems)
                .where(inArray(schema.purchaseOrderReceiptItems.organizationId, orgIds));
            await db
                .delete(schema.purchaseOrderReceipts)
                .where(inArray(schema.purchaseOrderReceipts.organizationId, orgIds));
            await db
                .delete(schema.purchaseOrderItems)
                .where(inArray(schema.purchaseOrderItems.organizationId, orgIds));
            await db
                .delete(schema.purchaseOrders)
                .where(inArray(schema.purchaseOrders.organizationId, orgIds));
            await db
                .delete(schema.stockEvents)
                .where(inArray(schema.stockEvents.organizationId, orgIds));
            await db
                .delete(schema.inventory)
                .where(inArray(schema.inventory.organizationId, orgIds));
            await db
                .delete(schema.products)
                .where(inArray(schema.products.organizationId, orgIds));
            await db
                .delete(schema.suppliers)
                .where(inArray(schema.suppliers.organizationId, orgIds));
            await db
                .delete(schema.locations)
                .where(inArray(schema.locations.organizationId, orgIds));
            await db
                .delete(schema.organizationAuditEvents)
                .where(inArray(schema.organizationAuditEvents.organizationId, orgIds));
            await db
                .delete(schema.organizationMemberships)
                .where(inArray(schema.organizationMemberships.organizationId, orgIds));
            await db
                .delete(schema.organizations)
                .where(inArray(schema.organizations.id, orgIds));
        }

        if (userIds.length > 0) {
            await db.delete(schema.users).where(inArray(schema.users.id, userIds));
        }
    });

    after(async () => {
        await closePostgresPool();
    });

    it('creates and retrieves purchase orders over HTTP with mapped *InCents fields and ISO timestamps', async () => {
        const server = await startTestServer();
        try {
            const org = await createOrganizationFixture('HTTP Create');
            const supplier = await createSupplier(org.organizationId, 'Acme Supply');
            const product1 = await createProductWithInventory(org.organizationId, { unitPriceInMinorUnits: 500 });
            const product2 = await createProductWithInventory(org.organizationId, { unitPriceInMinorUnits: 800 });
            const token = signUserToken(org.owner);

            const createResponse = await fetch(`${server.baseUrl}/api/purchase-orders`, {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    authorization: `Bearer ${token}`,
                    'x-organization-id': org.organizationId,
                },
                body: JSON.stringify({
                    supplierId: supplier.id,
                    status: 'pending',
                    expectedAt: '2030-06-15T12:00:00.000Z',
                    items: [
                        { productId: product1.id, orderedQuantity: 3, unitPriceInCents: 500 },
                        { productId: product2.id, orderedQuantity: 2, unitPriceInCents: 800 },
                    ],
                }),
            });
            assert.equal(createResponse.status, 201);
            const created = (await createResponse.json()) as PostgresPurchaseOrder;

            assert.equal(created.organizationId, org.organizationId);
            assert.equal(created.supplierId, supplier.id);
            assert.equal(created.subtotalInCents, 3100);
            assert.equal(created.totalPriceInCents, 3100);
            assert.equal(created.unitPriceInCents, 500);
            assert.equal(created.currencyCode, 'INR');
            assert.equal(created.status, 'pending');
            assert.equal(created.expectedAt, '2030-06-15T12:00:00.000Z');
            assert.ok(!Number.isNaN(Date.parse(created.orderedAt)));
            assert.ok(!Number.isNaN(Date.parse(created.createdAt)));
            assert.ok(!Number.isNaN(Date.parse(created.updatedAt)));
            assert.equal(created.items.length, 2);
            assert.equal(
                created.items.find((item) => item.productId === product1.id)?.totalPriceInCents,
                1500
            );
            assert.equal(
                created.items.find((item) => item.productId === product2.id)?.totalPriceInCents,
                1600
            );

            const headers = {
                authorization: `Bearer ${token}`,
                'x-organization-id': org.organizationId,
            };
            const [listRes, detailRes, bySupplierRes, byProductRes] = await Promise.all([
                fetch(`${server.baseUrl}/api/purchase-orders`, { headers }),
                fetch(`${server.baseUrl}/api/purchase-orders/${created.id}`, { headers }),
                fetch(`${server.baseUrl}/api/purchase-orders/supplier/${supplier.id}`, { headers }),
                fetch(`${server.baseUrl}/api/purchase-orders/product/${product2.id}`, { headers }),
            ]);

            assert.equal(listRes.status, 200);
            assert.equal(detailRes.status, 200);
            assert.equal(bySupplierRes.status, 200);
            assert.equal(byProductRes.status, 200);

            assert.equal(((await listRes.json()) as PostgresPurchaseOrder[]).length, 1);
            assert.equal(((await detailRes.json()) as PostgresPurchaseOrder).id, created.id);
            assert.equal(((await bySupplierRes.json()) as PostgresPurchaseOrder[]).length, 1);
            assert.equal(((await byProductRes.json()) as PostgresPurchaseOrder[]).length, 1);
        } finally {
            await server.close();
        }
    });

    it('enforces organization isolation across reads, creates, updates, receipts, and deletes', async () => {
        const server = await startTestServer();
        try {
            const orgA = await createOrganizationFixture('Isolation A');
            const orgB = await createOrganizationFixture('Isolation B');
            const supplierA = await createSupplier(orgA.organizationId, 'Supplier A');
            const supplierB = await createSupplier(orgB.organizationId, 'Supplier B');
            const productA = await createProductWithInventory(orgA.organizationId, { initialQuantity: 5 });
            const productB = await createProductWithInventory(orgB.organizationId, { initialQuantity: 9 });

            const orderB = await poService.create(orgB.organizationId, {
                supplierId: supplierB.id,
                status: 'pending',
                items: [{ productId: productB.id, orderedQuantity: 4, unitPriceInCents: 200 }],
            });

            const tokenA = signUserToken(orgA.owner);
            const headersA = {
                'content-type': 'application/json',
                authorization: `Bearer ${tokenA}`,
                'x-organization-id': orgA.organizationId,
            };

            // Cross-org reads return 404 or empty arrays
            assert.equal((await fetch(`${server.baseUrl}/api/purchase-orders/${orderB.id}`, { headers: headersA })).status, 404);
            const foreignSupplierList = await (
                await fetch(`${server.baseUrl}/api/purchase-orders/supplier/${supplierB.id}`, { headers: headersA })
            ).json();
            assert.deepEqual(foreignSupplierList, []);
            const foreignProductList = await (
                await fetch(`${server.baseUrl}/api/purchase-orders/product/${productB.id}`, { headers: headersA })
            ).json();
            assert.deepEqual(foreignProductList, []);

            // Cross-org supplier or product creation returns 404
            assert.equal(
                (
                    await fetch(`${server.baseUrl}/api/purchase-orders`, {
                        method: 'POST',
                        headers: headersA,
                        body: JSON.stringify({
                            supplierId: supplierB.id,
                            items: [{ productId: productA.id, orderedQuantity: 1, unitPriceInCents: 100 }],
                        }),
                    })
                ).status,
                404
            );
            assert.equal(
                (
                    await fetch(`${server.baseUrl}/api/purchase-orders`, {
                        method: 'POST',
                        headers: headersA,
                        body: JSON.stringify({
                            supplierId: supplierA.id,
                            items: [{ productId: productB.id, orderedQuantity: 1, unitPriceInCents: 100 }],
                        }),
                    })
                ).status,
                404
            );

            // Cross-org receive, patch, delete all return 404 and leave Org B unchanged
            assert.equal(
                (await fetch(`${server.baseUrl}/api/purchase-orders/${orderB.id}/receive`, { method: 'POST', headers: headersA, body: JSON.stringify({}) })).status,
                404
            );
            assert.equal(
                (await fetch(`${server.baseUrl}/api/purchase-orders/${orderB.id}`, { method: 'PATCH', headers: headersA, body: JSON.stringify({ status: 'cancelled' }) })).status,
                404
            );
            assert.equal(
                (await fetch(`${server.baseUrl}/api/purchase-orders/${orderB.id}`, { method: 'DELETE', headers: headersA })).status,
                404
            );

            // Cross-org location rejection on same-org PO receive
            const orderA = await poService.create(orgA.organizationId, {
                supplierId: supplierA.id,
                status: 'pending',
                items: [{ productId: productA.id, orderedQuantity: 2, unitPriceInCents: 100 }],
            });
            await assert.rejects(
                () =>
                    poService.receive(orgA.organizationId, orderA.id, orgA.owner.id, {
                        locationId: orgB.defaultLocation.id,
                    }),
                (err: unknown) => err instanceof NotFoundError
            );

            const unchangedB = await poService.findById(orgB.organizationId, orderB.id);
            assert.equal(unchangedB?.status, 'pending');
            const [invB] = await db
                .select()
                .from(schema.inventory)
                .where(and(eq(schema.inventory.organizationId, orgB.organizationId), eq(schema.inventory.productId, productB.id)));
            assert.equal(invB?.quantity, 9);
        } finally {
            await server.close();
        }
    });

    it('enforces Owner and Manager write permissions while keeping Staff read-only over HTTP', async () => {
        const server = await startTestServer();
        try {
            const org = await createOrganizationFixture('RBAC PO');
            const manager = await addMember(org.organizationId, 'Manager');
            const staff = await addMember(org.organizationId, 'Staff');
            const supplier = await createSupplier(org.organizationId);
            const product = await createProductWithInventory(org.organizationId, { initialQuantity: 4 });

            const managerHeaders = {
                'content-type': 'application/json',
                authorization: `Bearer ${signUserToken(manager)}`,
                'x-organization-id': org.organizationId,
            };
            const staffHeaders = {
                'content-type': 'application/json',
                authorization: `Bearer ${signUserToken(staff)}`,
                'x-organization-id': org.organizationId,
            };

            // Staff cannot create
            const staffCreateRes = await fetch(`${server.baseUrl}/api/purchase-orders`, {
                method: 'POST',
                headers: staffHeaders,
                body: JSON.stringify({
                    supplierId: supplier.id,
                    status: 'pending',
                    items: [{ productId: product.id, orderedQuantity: 2, unitPriceInCents: 300 }],
                }),
            });
            assert.equal(staffCreateRes.status, 403);

            // Manager creates and updates
            const managerCreateRes = await fetch(`${server.baseUrl}/api/purchase-orders`, {
                method: 'POST',
                headers: managerHeaders,
                body: JSON.stringify({
                    supplierId: supplier.id,
                    status: 'draft',
                    items: [{ productId: product.id, orderedQuantity: 2, unitPriceInCents: 300 }],
                }),
            });
            assert.equal(managerCreateRes.status, 201);
            const created = (await managerCreateRes.json()) as PostgresPurchaseOrder;

            // Staff can read
            assert.equal((await fetch(`${server.baseUrl}/api/purchase-orders/${created.id}`, { headers: staffHeaders })).status, 200);
            assert.equal((await fetch(`${server.baseUrl}/api/purchase-orders`, { headers: staffHeaders })).status, 200);

            // Staff cannot patch, receive, or delete
            assert.equal(
                (await fetch(`${server.baseUrl}/api/purchase-orders/${created.id}`, { method: 'PATCH', headers: staffHeaders, body: JSON.stringify({ status: 'pending' }) })).status,
                403
            );
            assert.equal(
                (await fetch(`${server.baseUrl}/api/purchase-orders/${created.id}/receive`, { method: 'POST', headers: staffHeaders, body: JSON.stringify({}) })).status,
                403
            );
            assert.equal(
                (await fetch(`${server.baseUrl}/api/purchase-orders/${created.id}`, { method: 'DELETE', headers: staffHeaders })).status,
                403
            );

            // Manager moves to pending and receives
            assert.equal(
                (await fetch(`${server.baseUrl}/api/purchase-orders/${created.id}`, { method: 'PATCH', headers: managerHeaders, body: JSON.stringify({ status: 'pending' }) })).status,
                200
            );
            const managerReceiveRes = await fetch(`${server.baseUrl}/api/purchase-orders/${created.id}/receive`, {
                method: 'POST',
                headers: managerHeaders,
                body: JSON.stringify({}),
            });
            assert.equal(managerReceiveRes.status, 200);
            assert.equal(((await managerReceiveRes.json()) as PostgresPurchaseOrder).status, 'received');
        } finally {
            await server.close();
        }
    });

    it('supports partial and complete receipts, default/explicit locationId, receivedByUserId, stock events, over-receipt 409, and duplicate prevention', async () => {
        const server = await startTestServer();
        try {
            const org = await createOrganizationFixture('Receipt Flow');
            const customBranch = await createLocation(org.organizationId, {
                name: 'East Branch',
                kind: 'branch',
            });
            const supplier = await createSupplier(org.organizationId);
            const product = await createProductWithInventory(org.organizationId, {
                unitPriceInMinorUnits: 400,
                initialQuantity: 10,
            });

            const order = await poService.create(org.organizationId, {
                supplierId: supplier.id,
                status: 'pending',
                items: [{ productId: product.id, orderedQuantity: 10, unitPriceInCents: 400 }],
            });
            const itemId = order.items[0]!.id;
            const headers = {
                'content-type': 'application/json',
                authorization: `Bearer ${signUserToken(org.owner)}`,
                'x-organization-id': org.organizationId,
            };

            // Partial receipt #1 using default warehouse: accept 4, reject 2 (total received 6)
            const partialRes = await fetch(`${server.baseUrl}/api/purchase-orders/${order.id}/receive`, {
                method: 'POST',
                headers,
                body: JSON.stringify({
                    items: [{ purchaseOrderItemId: itemId, acceptedQuantity: 4, rejectedQuantity: 2 }],
                }),
            });
            assert.equal(partialRes.status, 200);
            const partialOrder = (await partialRes.json()) as PostgresPurchaseOrder;
            assert.equal(partialOrder.status, 'partially_received');
            assert.equal(partialOrder.items[0]?.receivedQuantity, 6);
            assert.equal(partialOrder.items[0]?.acceptedQuantity, 4);
            assert.equal(partialOrder.items[0]?.rejectedQuantity, 2);

            // Verify receipt #1 & stock event & inventory (10 + 4 = 14)
            const receiptsAfterFirst = await db
                .select()
                .from(schema.purchaseOrderReceipts)
                .where(eq(schema.purchaseOrderReceipts.purchaseOrderId, order.id));
            assert.equal(receiptsAfterFirst.length, 1);
            assert.equal(receiptsAfterFirst[0]?.organizationId, org.organizationId);
            assert.equal(receiptsAfterFirst[0]?.locationId, org.defaultLocation.id);
            assert.equal(receiptsAfterFirst[0]?.receivedByUserId, org.owner.id);
            assert.equal(receiptsAfterFirst[0]?.deliveryNumber, 1);
            assert.equal(receiptsAfterFirst[0]?.totalReceivedQuantity, 6);
            assert.equal(receiptsAfterFirst[0]?.acceptedQuantity, 4);
            assert.equal(receiptsAfterFirst[0]?.rejectedQuantity, 2);

            const receiptItemsAfterFirst = await db
                .select()
                .from(schema.purchaseOrderReceiptItems)
                .where(eq(schema.purchaseOrderReceiptItems.receiptId, receiptsAfterFirst[0]!.id));
            assert.equal(receiptItemsAfterFirst.length, 1);
            assert.equal(receiptItemsAfterFirst[0]?.organizationId, org.organizationId);
            assert.equal(receiptItemsAfterFirst[0]?.receivedQuantity, 6);

            // Over-receipt (remaining is 4, requesting 5) -> 409 Conflict
            const overReceiptRes = await fetch(`${server.baseUrl}/api/purchase-orders/${order.id}/receive`, {
                method: 'POST',
                headers,
                body: JSON.stringify({
                    items: [{ purchaseOrderItemId: itemId, acceptedQuantity: 4, rejectedQuantity: 1 }],
                }),
            });
            assert.equal(overReceiptRes.status, 409);

            // Duplicate deliveryNumber -> 409 Conflict
            const duplicateDeliveryRes = await fetch(`${server.baseUrl}/api/purchase-orders/${order.id}/receive`, {
                method: 'POST',
                headers,
                body: JSON.stringify({
                    deliveryNumber: 1,
                    items: [{ purchaseOrderItemId: itemId, acceptedQuantity: 1, rejectedQuantity: 0 }],
                }),
            });
            assert.equal(duplicateDeliveryRes.status, 409);

            // Partially received PO cannot be modified or deleted -> 409 Conflict
            assert.equal(
                (await fetch(`${server.baseUrl}/api/purchase-orders/${order.id}`, { method: 'PATCH', headers, body: JSON.stringify({ status: 'cancelled' }) })).status,
                409
            );
            assert.equal(
                (await fetch(`${server.baseUrl}/api/purchase-orders/${order.id}`, { method: 'DELETE', headers })).status,
                409
            );

            // Complete remaining 4 units into explicit branch location (3 accepted, 1 rejected)
            const completeRes = await fetch(`${server.baseUrl}/api/purchase-orders/${order.id}/receive`, {
                method: 'POST',
                headers,
                body: JSON.stringify({
                    locationId: customBranch.id,
                    deliveryNumber: 2,
                    items: [{ purchaseOrderItemId: itemId, acceptedQuantity: 3, rejectedQuantity: 1 }],
                }),
            });
            assert.equal(completeRes.status, 200);
            const completedOrder = (await completeRes.json()) as PostgresPurchaseOrder;
            assert.equal(completedOrder.status, 'received');
            assert.equal(completedOrder.items[0]?.receivedQuantity, 10);
            assert.equal(completedOrder.items[0]?.acceptedQuantity, 7);
            assert.equal(completedOrder.items[0]?.rejectedQuantity, 3);

            // Retrying receipt on completed PO -> 409 Conflict
            const retryCompletedRes = await fetch(`${server.baseUrl}/api/purchase-orders/${order.id}/receive`, {
                method: 'POST',
                headers,
                body: JSON.stringify({}),
            });
            assert.equal(retryCompletedRes.status, 409);

            // Received PO cannot be updated or deleted -> 409 Conflict
            assert.equal(
                (await fetch(`${server.baseUrl}/api/purchase-orders/${order.id}`, { method: 'PATCH', headers, body: JSON.stringify({ expectedAt: null }) })).status,
                409
            );
            assert.equal(
                (await fetch(`${server.baseUrl}/api/purchase-orders/${order.id}`, { method: 'DELETE', headers })).status,
                409
            );

            // Verify final inventory (10 + 4 + 3 = 17) and two STOCK_IN events
            const [inv] = await db
                .select()
                .from(schema.inventory)
                .where(and(eq(schema.inventory.organizationId, org.organizationId), eq(schema.inventory.productId, product.id)));
            assert.equal(inv?.quantity, 17);

            const events = await db
                .select()
                .from(schema.stockEvents)
                .where(and(eq(schema.stockEvents.organizationId, org.organizationId), eq(schema.stockEvents.productId, product.id)));
            assert.equal(events.length, 2);
            assert.deepEqual(
                events.map((e) => ({ type: e.eventType, qty: e.quantity })).sort((a, b) => b.qty - a.qty),
                [
                    { type: 'STOCK_IN', qty: 4 },
                    { type: 'STOCK_IN', qty: 3 },
                ]
            );
        } finally {
            await server.close();
        }
    });

    it('auto-provisions Default Warehouse when receiving an order for a legacy organization without locations and allows deleting pending orders', async () => {
        const owner = await createTestUser();
        const orgId = randomUUID();
        createdOrganizationIds.push(orgId);
        await db.insert(schema.organizations).values({
            id: orgId,
            name: 'Legacy Pre-Warehouse Org',
            status: 'active',
        });
        await db.insert(schema.organizationMemberships).values({
            organizationId: orgId,
            userId: owner.id,
            role: 'Owner',
            status: 'active',
        });

        const supplier = await createSupplier(orgId);
        const product = await createProductWithInventory(orgId, { initialQuantity: 3 });

        const deletable = await poService.create(orgId, {
            supplierId: supplier.id,
            status: 'pending',
            items: [{ productId: product.id, orderedQuantity: 2, unitPriceInCents: 100 }],
        });
        const deleted = await poService.remove(orgId, deletable.id);
        assert.equal(deleted?.id, deletable.id);
        assert.equal(await poService.findById(orgId, deletable.id), undefined);

        const receivable = await poService.create(orgId, {
            supplierId: supplier.id,
            status: 'pending',
            items: [{ productId: product.id, orderedQuantity: 5, unitPriceInCents: 100 }],
        });
        const received = await poService.receive(orgId, receivable.id, owner.id);
        assert.equal(received.status, 'received');

        const [receipt] = await db
            .select()
            .from(schema.purchaseOrderReceipts)
            .where(eq(schema.purchaseOrderReceipts.purchaseOrderId, receivable.id));
        assert.ok(receipt);

        const locations = await db
            .select()
            .from(schema.locations)
            .where(eq(schema.locations.organizationId, orgId));
        assert.equal(locations.length, 1);
        assert.equal(locations[0]?.id, receipt.locationId);
        assert.equal(locations[0]?.kind, 'warehouse');
    });

    it('rolls back inventory, receipts, PO items, and stock events atomically when receiving fails on another line', async () => {
        const org = await createOrganizationFixture('Rollback');
        const supplier = await createSupplier(org.organizationId);
        const productWithInv = await createProductWithInventory(org.organizationId, { initialQuantity: 10 });
        const productWithoutInv = await createProductWithInventory(org.organizationId, { skipInventory: true });

        const order = await poService.create(org.organizationId, {
            supplierId: supplier.id,
            status: 'pending',
            items: [
                { productId: productWithInv.id, orderedQuantity: 5, unitPriceInCents: 200 },
                { productId: productWithoutInv.id, orderedQuantity: 3, unitPriceInCents: 300 },
            ],
        });

        await assert.rejects(
            () => poService.receive(org.organizationId, order.id, org.owner.id),
            (err: unknown) => err instanceof NotFoundError && /Inventory for product/.test(err.message)
        );

        const [reloadedOrder] = [await poService.findById(org.organizationId, order.id)];
        assert.equal(reloadedOrder?.status, 'pending');
        assert.equal(reloadedOrder?.items[0]?.receivedQuantity, 0);
        assert.equal(reloadedOrder?.items[1]?.receivedQuantity, 0);

        const [inv] = await db
            .select()
            .from(schema.inventory)
            .where(
                and(
                    eq(schema.inventory.organizationId, org.organizationId),
                    eq(schema.inventory.productId, productWithInv.id)
                )
            );
        assert.equal(inv?.quantity, 10);

        const receipts = await db
            .select()
            .from(schema.purchaseOrderReceipts)
            .where(eq(schema.purchaseOrderReceipts.purchaseOrderId, order.id));
        assert.equal(receipts.length, 0);

        const stockEvents = await db
            .select()
            .from(schema.stockEvents)
            .where(eq(schema.stockEvents.organizationId, org.organizationId));
        assert.equal(stockEvents.length, 0);
    });

    it('serializes concurrent receipt attempts cleanly without lost updates or over-receipts', async () => {
        const org = await createOrganizationFixture('Concurrency');
        // Pre-create extra location as well to ensure no lock issues
        await createDefaultWarehouse(org.organizationId);
        const supplier = await createSupplier(org.organizationId);
        const product = await createProductWithInventory(org.organizationId, { initialQuantity: 20 });

        // Case A: Two competing partial receipts of 3 units on a 5-unit PO -> 1 succeeds, 1 gets 409 Conflict
        const competingOrder = await poService.create(org.organizationId, {
            supplierId: supplier.id,
            status: 'pending',
            items: [{ productId: product.id, orderedQuantity: 5, unitPriceInCents: 500 }],
        });
        const competingItemId = competingOrder.items[0]!.id;

        const competingResults = await Promise.allSettled([
            poService.receive(org.organizationId, competingOrder.id, org.owner.id, {
                items: [{ purchaseOrderItemId: competingItemId, acceptedQuantity: 3, rejectedQuantity: 0 }],
            }),
            poService.receive(org.organizationId, competingOrder.id, org.owner.id, {
                items: [{ purchaseOrderItemId: competingItemId, acceptedQuantity: 3, rejectedQuantity: 0 }],
            }),
        ]);

        const competingFulfilled = competingResults.filter((r) => r.status === 'fulfilled');
        const competingRejected = competingResults.filter((r) => r.status === 'rejected');
        assert.equal(competingFulfilled.length, 1);
        assert.equal(competingRejected.length, 1);
        assert.ok(competingRejected[0]?.reason instanceof ConflictError);

        // Case B: Two valid concurrent partial receipts of 2 units each -> both serialize and persist distinct delivery numbers (2 + 2 = 4)
        const parallelOrder = await poService.create(org.organizationId, {
            supplierId: supplier.id,
            status: 'pending',
            items: [{ productId: product.id, orderedQuantity: 5, unitPriceInCents: 500 }],
        });
        const parallelItemId = parallelOrder.items[0]!.id;

        const parallelResults = await Promise.allSettled([
            poService.receive(org.organizationId, parallelOrder.id, org.owner.id, {
                items: [{ purchaseOrderItemId: parallelItemId, acceptedQuantity: 2, rejectedQuantity: 0 }],
            }),
            poService.receive(org.organizationId, parallelOrder.id, org.owner.id, {
                items: [{ purchaseOrderItemId: parallelItemId, acceptedQuantity: 2, rejectedQuantity: 0 }],
            }),
        ]);
        assert.equal(parallelResults.filter((r) => r.status === 'fulfilled').length, 2);

        const finalParallel = await poService.findById(org.organizationId, parallelOrder.id);
        assert.equal(finalParallel?.status, 'partially_received');
        assert.equal(finalParallel?.items[0]?.receivedQuantity, 4);

        const parallelReceipts = await db
            .select()
            .from(schema.purchaseOrderReceipts)
            .where(eq(schema.purchaseOrderReceipts.purchaseOrderId, parallelOrder.id));
        assert.deepEqual(
            parallelReceipts.map((r) => r.deliveryNumber).sort((a, b) => a - b),
            [1, 2]
        );

        // Final inventory: 20 + 3 + 2 + 2 = 27 (zero lost updates)
        const [inv] = await db
            .select()
            .from(schema.inventory)
            .where(and(eq(schema.inventory.organizationId, org.organizationId), eq(schema.inventory.productId, product.id)));
        assert.equal(inv?.quantity, 27);
    });
});
