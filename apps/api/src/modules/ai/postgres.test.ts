import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import * as schema from '../../db/schema.pg';
import type { PostgresDb } from '../auth/postgres';
import { createPostgresAiService } from './postgres';

const organizationAId = '11111111-1111-4111-8111-111111111111';
const organizationBId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const productAId = '22222222-2222-4222-8222-222222222222';
const productBId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const transactionId = '33333333-3333-4333-8333-333333333333';
const saleItemId = '44444444-4444-4444-8444-444444444444';
const stockEventId = '55555555-5555-4555-8555-555555555555';

const originalFetch = globalThis.fetch;
const originalSecret = process.env.AI_SERVICE_JWT_SECRET;
const originalIssuer = process.env.AI_SERVICE_JWT_ISSUER;
const originalAudience = process.env.AI_SERVICE_JWT_AUDIENCE;

afterEach(() => {
  globalThis.fetch = originalFetch;
  if (originalSecret === undefined) delete process.env.AI_SERVICE_JWT_SECRET;
  else process.env.AI_SERVICE_JWT_SECRET = originalSecret;
  if (originalIssuer === undefined) delete process.env.AI_SERVICE_JWT_ISSUER;
  else process.env.AI_SERVICE_JWT_ISSUER = originalIssuer;
  if (originalAudience === undefined) delete process.env.AI_SERVICE_JWT_AUDIENCE;
  else process.env.AI_SERVICE_JWT_AUDIENCE = originalAudience;
});

describe('PostgreSQL AI forecast source projection', () => {
  it('projects scoped sale and event identifiers into the internal payload', async () => {
    process.env.AI_SERVICE_JWT_SECRET = 'postgres-ai-projection-secret-at-least-32-bytes';
    process.env.AI_SERVICE_JWT_ISSUER = 'inventix-api';
    process.env.AI_SERVICE_JWT_AUDIENCE = 'inventix-ai-service';

    const selections: Array<{ table: unknown; fields: Record<string, unknown> | undefined }> = [];
    const whereConditions: Array<{ table: unknown; condition: unknown }> = [];
    const joinConditions: Array<{ table: unknown; condition: unknown }> = [];
    const dbStub = {
      select(fields?: Record<string, unknown>) {
        const query: Record<string, unknown> = {};
        const chain = {
          from(table: unknown) { query.table = table; return chain; },
          innerJoin(table: unknown, condition: unknown) {
            joinConditions.push({ table, condition });
            return chain;
          },
          where(condition: unknown) {
            whereConditions.push({ table: query.table, condition });
            return chain;
          },
          orderBy() { return chain; },
          then(resolve: (value: unknown[]) => unknown, reject?: (reason: unknown) => unknown) {
            const table = query.table;
            selections.push({ table, fields });
            const rows = table === schema.products
              ? [{ id: productAId }]
              : table === schema.saleItems
                ? [{
                  id: saleItemId, transactionId, productId: productAId, quantity: 2,
                  soldAt: new Date('2026-01-02T10:00:00.000Z'),
                  unitPriceInCents: 500, totalPriceInCents: 1000,
                }]
                : table === schema.stockEvents
                  ? [{
                    id: stockEventId, productId: productAId, eventType: 'SALE', quantity: 2,
                    createdAt: new Date('2026-01-02T10:00:01.000Z'),
                  }]
                  : [];
            return Promise.resolve(rows).then(resolve, reject);
          },
        };
        return chain;
      },
    } as unknown as PostgresDb;

    let sentBody: Record<string, unknown> | undefined;
    globalThis.fetch = (async (_input, init) => {
      sentBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const service = createPostgresAiService(dbStub);
    await service.forecast(productAId, organizationAId, {});

    const saleSelection = selections.find((entry) => entry.table === schema.saleItems);
    const eventSelection = selections.find((entry) => entry.table === schema.stockEvents);
    type Comparison = { left: unknown; operator: string; right: unknown };
    const flattenSql = (value: unknown, output: unknown[] = [], seen = new Set<object>()): unknown[] => {
      if (Array.isArray(value)) {
        value.forEach((entry) => flattenSql(entry, output, seen));
        return output;
      }
      if (value === null || typeof value !== 'object' || seen.has(value)) {
        if (value !== null && typeof value === 'object') output.push(value);
        return output;
      }
      seen.add(value);
      const chunks = (value as { queryChunks?: unknown[] }).queryChunks;
      if (Array.isArray(chunks)) {
        chunks.forEach((entry) => flattenSql(entry, output, seen));
      } else {
        output.push(value);
      }
      return output;
    };
    const comparisons = (expression: unknown): Comparison[] => {
      const chunks = flattenSql(expression);
      const result: Comparison[] = [];
      for (let index = 0; index + 2 < chunks.length; index += 1) {
        const operatorChunk = chunks[index + 1] as { value?: unknown } | undefined;
        if (!Array.isArray(operatorChunk?.value)) continue;
        const operator = operatorChunk.value.join('').trim();
        if (operator === '=') {
          result.push({ left: chunks[index], operator, right: chunks[index + 2] });
        }
      }
      return result;
    };
    const assertBoundEquality = (expression: unknown, column: unknown, expectedValue: string) => {
      assert.ok(comparisons(expression).some((comparison) =>
        comparison.left === column
        && comparison.operator === '='
        && (comparison.right as { value?: unknown } | undefined)?.value === expectedValue
      ), `expected equality predicate for ${String((column as { name?: unknown }).name)} = ${expectedValue}`);
    };
    const assertColumnEquality = (expression: unknown, left: unknown, right: unknown) => {
      assert.ok(comparisons(expression).some((comparison) =>
        comparison.left === left
        && comparison.operator === '='
        && comparison.right === right
      ), `expected equality predicate between ${(left as { name?: string }).name} and ${(right as { name?: string }).name}`);
    };
    const whereFor = (table: unknown) => whereConditions.find((entry) => entry.table === table)?.condition;
    const productWhere = whereFor(schema.products);
    const salesWhere = whereFor(schema.saleItems);
    const eventsWhere = whereFor(schema.stockEvents);
    const inventoryWhere = whereFor(schema.inventory);
    const transactionJoin = joinConditions.find((entry) => entry.table === schema.saleTransactions)?.condition;

    assertBoundEquality(productWhere, schema.products.id, productAId);
    assertBoundEquality(productWhere, schema.products.organizationId, organizationAId);
    assertBoundEquality(salesWhere, schema.saleItems.organizationId, organizationAId);
    assertBoundEquality(salesWhere, schema.saleItems.productId, productAId);
    assertColumnEquality(transactionJoin, schema.saleTransactions.id, schema.saleItems.transactionId);
    assertColumnEquality(transactionJoin, schema.saleTransactions.organizationId, schema.saleItems.organizationId);
    assertBoundEquality(eventsWhere, schema.stockEvents.organizationId, organizationAId);
    assertBoundEquality(eventsWhere, schema.stockEvents.productId, productAId);
    assertBoundEquality(inventoryWhere, schema.inventory.organizationId, organizationAId);
    assertBoundEquality(inventoryWhere, schema.inventory.productId, productAId);

    // Organization B and product B are distinct from the requested scope and
    // must not appear as satisfying bound values in any scoped query.
    for (const [expression, column] of [
      [productWhere, schema.products.id],
      [productWhere, schema.products.organizationId],
      [salesWhere, schema.saleItems.organizationId],
      [salesWhere, schema.saleItems.productId],
      [eventsWhere, schema.stockEvents.organizationId],
      [eventsWhere, schema.stockEvents.productId],
      [inventoryWhere, schema.inventory.organizationId],
      [inventoryWhere, schema.inventory.productId],
    ] as const) {
      const unexpected = column === schema.products.id
        || column === schema.saleItems.productId
        || column === schema.stockEvents.productId
        || column === schema.inventory.productId
        ? productBId
        : organizationBId;
      assert.equal(comparisons(expression).some((comparison) =>
        comparison.left === column && comparison.operator === '=' &&
        (comparison.right as { value?: unknown } | undefined)?.value === unexpected
      ), false);
    }

    assert.ok(saleSelection?.fields);
    assert.deepEqual(Object.keys(saleSelection.fields), [
      'id', 'transactionId', 'productId', 'quantity', 'soldAt',
      'unitPriceInCents', 'totalPriceInCents',
    ]);
    assert.ok(eventSelection?.fields);
    assert.deepEqual(Object.keys(eventSelection.fields), [
      'id', 'productId', 'eventType', 'quantity', 'createdAt',
    ]);

    assert.deepEqual((sentBody?.sales as Array<Record<string, unknown>>)[0], {
      id: saleItemId,
      transactionId,
      productId: productAId,
      quantity: 2,
      soldAt: '2026-01-02T10:00:00.000Z',
      unitPriceInCents: 500,
      totalPriceInCents: 1000,
    });
    assert.deepEqual((sentBody?.stockEvents as Array<Record<string, unknown>>)[0], {
      id: stockEventId,
      productId: productAId,
      eventType: 'SALE',
      quantity: 2,
      createdAt: '2026-01-02T10:00:01.000Z',
    });
    assert.equal(sentBody?.observationEvidence, undefined);
    assert.equal(sentBody?.missingDatePolicy, 'exclude');
  });
});
