import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { toInventorySnapshots, toSalesPayload, toStockEventsPayload } from './payloads';
import type { Inventory, Sale, StockEvent } from '../../db/schema';

describe('AI payload mappers', () => {
  it('maps Express sales rows into the FastAPI sales contract', () => {
    const sales = [
      {
        id: 'sale-1',
        productId: '11111111-1111-1111-1111-111111111111',
        quantity: 3,
        unitPriceInCents: 500,
        totalPriceInCents: 1500,
        soldAt: '2026-01-02 10:00:00',
        createdAt: '2026-01-02 10:00:01',
      },
    ] as Sale[];

    assert.deepEqual(toSalesPayload(sales), [
      {
        productId: '11111111-1111-1111-1111-111111111111',
        quantity: 3,
        soldAt: '2026-01-02 10:00:00',
        unitPriceInCents: 500,
        totalPriceInCents: 1500,
      },
    ]);
  });

  it('returns an empty snapshot list when inventory is missing', () => {
    assert.deepEqual(toInventorySnapshots(undefined), []);
  });

  it('includes reorderLevel from Express inventory', () => {
    const record = {
      id: 'inv-1',
      productId: '11111111-1111-1111-1111-111111111111',
      quantity: 12,
      reservedQuantity: 2,
      reorderLevel: 5,
      createdAt: '2026-01-01 00:00:00',
      updatedAt: '2026-01-01 00:00:00',
    } as Inventory;

    assert.deepEqual(toInventorySnapshots(record), [
      {
        productId: '11111111-1111-1111-1111-111111111111',
        quantity: 12,
        reservedQuantity: 2,
        reorderLevel: 5,
      },
    ]);
  });

  it('maps stock events without dropping createdAt', () => {
    const events = [
      {
        id: 'evt-1',
        productId: '11111111-1111-1111-1111-111111111111',
        eventType: 'STOCK_IN',
        quantity: 8,
        reason: 'receiving',
        createdAt: '2026-01-03 09:00:00',
      },
    ] as StockEvent[];

    assert.deepEqual(toStockEventsPayload(events), events);
  });
});
