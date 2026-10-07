import { ConflictError } from '../../utils/errors';

export function assertReservedQuantityDoesNotExceedQuantity(
  quantity: number,
  reservedQuantity: number
): void {
  if (reservedQuantity > quantity) {
    throw new ConflictError(
      `Reserved quantity (${reservedQuantity}) cannot exceed quantity (${quantity})`
    );
  }
}

export function resolveInventoryQuantities(
  current: { quantity: number; reservedQuantity: number },
  patch: { quantity?: number; reservedQuantity?: number }
): { quantity: number; reservedQuantity: number } {
  const quantity = patch.quantity ?? current.quantity;
  const reservedQuantity = patch.reservedQuantity ?? current.reservedQuantity;

  assertReservedQuantityDoesNotExceedQuantity(quantity, reservedQuantity);

  return { quantity, reservedQuantity };
}
