import type { Inventory, Sale, StockEvent } from '../../db/schema';

export function toSalesPayload(sales: Sale[]) {
  return sales.map((sale) => ({
    productId: sale.productId,
    quantity: sale.quantity,
    soldAt: sale.soldAt,
    unitPriceInCents: sale.unitPriceInCents,
    totalPriceInCents: sale.totalPriceInCents,
  }));
}

export function toStockEventsPayload(events: StockEvent[]) {
  return events.map((event) => ({
    id: event.id,
    productId: event.productId,
    eventType: event.eventType,
    quantity: event.quantity,
    reason: event.reason,
    createdAt: event.createdAt,
  }));
}

export function toInventorySnapshots(record: Inventory | undefined) {
  if (!record) {
    return [];
  }

  return [
    {
      productId: record.productId,
      quantity: record.quantity,
      reservedQuantity: record.reservedQuantity,
      reorderLevel: record.reorderLevel,
    },
  ];
}
