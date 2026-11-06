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

async function requireProduct(productId: string, organizationId: string): Promise<void> {
  const product = await productsRepo.findByIdForOrganization(productId, organizationId);
  if (!product) {
    throw new NotFoundError(`Product with ID '${productId}' not found`);
  }
}

export async function loadProductContext(
  productId: string,
  organizationId: string
) {
  await requireProduct(productId, organizationId);

  const [sales, stockEvents, inventoryRecord] = await Promise.all([
    salesRepo.findByProductId(productId, organizationId),
    stockEventsRepo.findByProductIdForOrganization(productId, organizationId),
    inventoryRepo.findByProductIdForOrganization(productId, organizationId),
  ]);

  return {
    sales: toSalesPayload(sales),
    stockEvents: toStockEventsPayload(stockEvents),
    inventorySnapshots: toInventorySnapshots(inventoryRecord),
  };
}

export async function forecastProduct(
  productId: string,
  input: ForecastRequestInput,
  organizationId: string
) {
  const { sales } = await loadProductContext(productId, organizationId);

  return callAiService({
    path: '/forecast',
    organizationId,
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

export async function analyzeStockout(
  productId: string,
  input: StockoutRequestInput,
  organizationId: string
) {
  const { sales, stockEvents, inventorySnapshots } = await loadProductContext(
    productId,
    organizationId
  );

  return callAiService({
    path: '/stockout',
    organizationId,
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
  input: ReplenishmentRequestInput,
  organizationId: string
) {
  const { sales, stockEvents, inventorySnapshots } = await loadProductContext(
    productId,
    organizationId
  );

  // Advisory only: never persist recommendations or mutate inventory / purchase orders.
  return callAiService({
    path: '/replenishment',
    organizationId,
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
