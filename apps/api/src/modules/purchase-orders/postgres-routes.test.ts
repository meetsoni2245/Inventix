import assert from 'node:assert/strict';
import type { NextFunction, Request, Response } from 'express';
import { describe, it } from 'node:test';
import { NotFoundError } from '../../utils/errors';
import { createPostgresPurchaseOrderRouter } from './postgres-routes';
import type { PostgresPurchaseOrder, PostgresPurchaseOrderService } from './postgres';

const orgId = '00000000-0000-4000-8000-000000000001';
const userId = '00000000-0000-4000-8000-000000000002';
const supplierId = '00000000-0000-4000-8000-000000000010';
const productId = '00000000-0000-4000-8000-000000000020';
const purchaseOrderId = '00000000-0000-4000-8000-000000000030';
const purchaseOrderItemId = '00000000-0000-4000-8000-000000000040';
const locationId = '00000000-0000-4000-8000-000000000050';

const sampleOrder: PostgresPurchaseOrder = {
    id: purchaseOrderId,
    organizationId: orgId,
    supplierId,
    productId,
    poNumber: 'PO-TEST-1',
    currencyCode: 'INR',
    subtotalInCents: 1000,
    quantity: 2,
    unitPriceInCents: 500,
    totalPriceInCents: 1000,
    status: 'pending',
    orderedAt: new Date(0).toISOString(),
    expectedAt: null,
    createdAt: new Date(0).toISOString(),
    updatedAt: new Date(0).toISOString(),
    items: [
        {
            id: purchaseOrderItemId,
            purchaseOrderId,
            productId,
            orderedQuantity: 2,
            receivedQuantity: 0,
            acceptedQuantity: 0,
            rejectedQuantity: 0,
            unitPriceInCents: 500,
            totalPriceInCents: 1000,
            createdAt: new Date(0).toISOString(),
            updatedAt: new Date(0).toISOString(),
        },
    ],
};

type Layer = {
    route?: {
        path: string;
        methods: Record<string, boolean>;
        stack: Array<{ handle: (req: Request, res: Response, next: NextFunction) => unknown }>;
    };
};

type TestResponse = Response & { statusCode: number; body: unknown };

function response(): TestResponse {
    const result = { statusCode: 200, body: undefined as unknown } as TestResponse;
    Object.defineProperty(result, 'status', {
        value: (code: number) => {
            result.statusCode = code;
            return result;
        },
    });
    Object.defineProperty(result, 'json', {
        value: (body: unknown) => {
            result.body = body;
            return result;
        },
    });
    return result;
}

function getHandler(
    router: ReturnType<typeof createPostgresPurchaseOrderRouter>,
    method: string,
    path: string
) {
    const layer = (router as unknown as { stack: Layer[] }).stack.find(
        (entry) => entry.route?.path === path && entry.route.methods[method]
    );
    assert.ok(layer?.route?.stack[0]?.handle);
    return layer.route.stack[0].handle;
}

function makeRequest(options: {
    role?: 'Owner' | 'Manager' | 'Staff';
    body?: unknown;
    params?: Record<string, string>;
}): Request {
    return {
        organization: {
            organizationId: orgId,
            userId,
            role: options.role ?? 'Owner',
        },
        body: options.body ?? {},
        params: options.params ?? {},
    } as unknown as Request;
}

function makeService(calls: unknown[]): PostgresPurchaseOrderService {
    return {
        findAll: async (organizationId) => {
            calls.push(['findAll', organizationId]);
            return [sampleOrder];
        },
        findById: async (organizationId, id) => {
            calls.push(['findById', organizationId, id]);
            return id === purchaseOrderId ? sampleOrder : undefined;
        },
        findBySupplierId: async (organizationId, supId) => {
            calls.push(['findBySupplierId', organizationId, supId]);
            return [sampleOrder];
        },
        findByProductId: async (organizationId, prodId) => {
            calls.push(['findByProductId', organizationId, prodId]);
            return [sampleOrder];
        },
        create: async (organizationId, input) => {
            calls.push(['create', organizationId, input]);
            return sampleOrder;
        },
        update: async (organizationId, id, input) => {
            calls.push(['update', organizationId, id, input]);
            return sampleOrder;
        },
        receive: async (organizationId, id, actorUserId, receipt) => {
            calls.push(['receive', organizationId, id, actorUserId, receipt]);
            return { ...sampleOrder, status: 'received' };
        },
        remove: async (organizationId, id) => {
            calls.push(['remove', organizationId, id]);
            return id === purchaseOrderId ? sampleOrder : undefined;
        },
    };
}

describe('PostgreSQL purchase order routes', () => {
    it('allows Staff read access while preserving organization scoping', async () => {
        const calls: unknown[] = [];
        const router = createPostgresPurchaseOrderRouter(makeService(calls));
        const listRes = response();
        await getHandler(router, 'get', '/')(makeRequest({ role: 'Staff' }), listRes, (err) => {
            throw err;
        });
        assert.equal(listRes.statusCode, 200);
        assert.deepEqual(listRes.body, [sampleOrder]);

        const detailRes = response();
        await getHandler(router, 'get', '/:id')(
            makeRequest({ role: 'Staff', params: { id: purchaseOrderId } }),
            detailRes,
            (err) => {
                throw err;
            }
        );
        assert.equal(detailRes.statusCode, 200);
        assert.deepEqual(calls, [
            ['findAll', orgId],
            ['findById', orgId, purchaseOrderId],
        ]);
    });

    it('rejects Staff mutations with 403 before calling the service', async () => {
        const calls: unknown[] = [];
        const router = createPostgresPurchaseOrderRouter(makeService(calls));

        for (const [method, path, body] of [
            ['post', '/', { supplierId, items: [{ productId, orderedQuantity: 1, unitPriceInCents: 100 }] }],
            ['post', '/:id/receive', {}],
            ['patch', '/:id', { status: 'pending' }],
            ['delete', '/:id', {}],
        ] as const) {
            const res = response();
            await getHandler(router, method, path)(
                makeRequest({ role: 'Staff', body, params: { id: purchaseOrderId } }),
                res,
                (err) => {
                    throw err;
                }
            );
            assert.equal(res.statusCode, 403);
        }
        assert.deepEqual(calls, []);
    });

    it('forwards authenticated actor userId, optional locationId, and validated payload on receive', async () => {
        const calls: unknown[] = [];
        const router = createPostgresPurchaseOrderRouter(makeService(calls));
        const res = response();
        await getHandler(router, 'post', '/:id/receive')(
            makeRequest({
                role: 'Manager',
                params: { id: purchaseOrderId },
                body: {
                    locationId,
                    deliveryNumber: 2,
                    items: [{ purchaseOrderItemId, acceptedQuantity: 1, rejectedQuantity: 1 }],
                },
            }),
            res,
            (err) => {
                throw err;
            }
        );

        assert.equal(res.statusCode, 200);
        assert.deepEqual(calls, [
            [
                'receive',
                orgId,
                purchaseOrderId,
                userId,
                {
                    locationId,
                    deliveryNumber: 2,
                    items: [{ purchaseOrderItemId, acceptedQuantity: 1, rejectedQuantity: 1 }],
                },
            ],
        ]);
    });

    it('supports empty-body complete receipt and rejects unrecognized receipt fields before calling service', async () => {
        const calls: unknown[] = [];
        const router = createPostgresPurchaseOrderRouter(makeService(calls));

        const emptyRes = response();
        await getHandler(router, 'post', '/:id/receive')(
            makeRequest({ role: 'Owner', params: { id: purchaseOrderId }, body: {} }),
            emptyRes,
            (err) => {
                throw err;
            }
        );
        assert.equal(emptyRes.statusCode, 200);
        assert.deepEqual(calls, [['receive', orgId, purchaseOrderId, userId, undefined]]);

        let forwarded: unknown;
        const badRes = response();
        await getHandler(router, 'post', '/:id/receive')(
            makeRequest({
                role: 'Owner',
                params: { id: purchaseOrderId },
                body: { unexpectedField: true },
            }),
            badRes,
            (err) => {
                forwarded = err;
            }
        );
        assert.ok(forwarded);
        assert.equal(calls.length, 1);
    });

    it('forwards NotFoundError when detail or delete target does not exist', async () => {
        const calls: unknown[] = [];
        const router = createPostgresPurchaseOrderRouter(makeService(calls));
        let forwardedGet: unknown;
        await getHandler(router, 'get', '/:id')(
            makeRequest({ params: { id: '00000000-0000-4000-8000-000000000999' } }),
            response(),
            (err) => {
                forwardedGet = err;
            }
        );
        assert.ok(forwardedGet instanceof NotFoundError);

        let forwardedDelete: unknown;
        await getHandler(router, 'delete', '/:id')(
            makeRequest({ params: { id: '00000000-0000-4000-8000-000000000999' } }),
            response(),
            (err) => {
                forwardedDelete = err;
            }
        );
        assert.ok(forwardedDelete instanceof NotFoundError);
    });
});
