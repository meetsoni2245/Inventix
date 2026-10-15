import { NotFoundError } from '../../utils/errors';
import { callAiService } from '../../utils/ai-client';
import * as productsRepo from '../products/repository';
import * as salesRepo from '../sales/repository';
import * as stockEventsRepo from '../stock-events/repository';
import * as inventoryRepo from '../inventory/repository';
import { toInventorySnapshots, toSalesPayload, toStockEventsPayload } from './payloads';
import type {
  ForecastRequestInput,
  ReplenishmentRequestInput,
  StockoutRequestInput,
} from './schema';

async function requireProduct(productId: string): Promise<void> {
  const product = await productsRepo.findById(productId);
  if (!product) {
    throw new NotFoundError(`Product with ID '${productId}' not found`);
  }
}

async function loadProductContext(productId: string) {
  await requireProduct(productId);

  const [sales, stockEvents, inventoryRecord] = await Promise.all([
    salesRepo.findByProductId(productId),
    stockEventsRepo.findByProductId(productId),
    inventoryRepo.findByProductId(productId),
  ]);

  return {
    sales: toSalesPayload(sales),
    stockEvents: toStockEventsPayload(stockEvents),
    inventorySnapshots: toInventorySnapshots(inventoryRecord),
  };
}

export async function forecastProduct(productId: string, input: ForecastRequestInput) {
  const { sales } = await loadProductContext(productId);

  return callAiService({
    path: '/forecast',
    body: {
      sales,
      forecastHorizonDays: input.forecastHorizonDays ?? 7,
      windowDays: input.windowDays ?? 7,
      missingDatePolicy: input.missingDatePolicy ?? 'impute_zero',
      runEvaluation: input.runEvaluation ?? true,
      evalHorizonDays: input.evalHorizonDays ?? 7,
    },
  });
}

export async function analyzeStockout(productId: string, input: StockoutRequestInput) {
  const { sales, stockEvents, inventorySnapshots } = await loadProductContext(productId);

  return callAiService({
    path: '/stockout',
    body: {
      sales,
      stockEvents,
      inventorySnapshots,
      baselineWindowDays: input.baselineWindowDays ?? 14,
    },
  });
}

export async function recommendReplenishment(
  productId: string,
  input: ReplenishmentRequestInput
) {
  const { sales, stockEvents, inventorySnapshots } = await loadProductContext(productId);

  // Advisory only: never persist recommendations or mutate inventory / purchase orders.
  return callAiService({
    path: '/replenishment',
    body: {
      sales,
      stockEvents,
      inventorySnapshots,
      planningHorizonDays: input.planningHorizonDays ?? 7,
      leadTimeDays: input.leadTimeDays ?? 3,
      safetyStockDays: input.safetyStockDays ?? 2,
      baselineWindowDays: input.baselineWindowDays ?? 14,
    },
  });
}
