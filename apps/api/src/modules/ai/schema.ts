import { z } from 'zod';

export const productIdParamSchema = z.string().uuid('Product ID must be a valid UUID');

export const forecastRequestSchema = z.object({
  forecastHorizonDays: z.number().int().min(1).max(365).optional(),
  windowDays: z.number().int().min(1).max(365).optional(),
  missingDatePolicy: z.enum(['impute_zero', 'exclude']).optional(),
  runEvaluation: z.boolean().optional(),
  evalHorizonDays: z.number().int().min(1).max(90).optional(),
});

export const stockoutRequestSchema = z.object({
  baselineWindowDays: z.number().int().min(1).max(365).optional(),
});

export const replenishmentRequestSchema = z.object({
  planningHorizonDays: z.number().int().min(1).max(90).optional(),
  leadTimeDays: z.number().int().min(0).max(60).optional(),
  safetyStockDays: z.number().int().min(0).max(30).optional(),
  baselineWindowDays: z.number().int().min(1).max(365).optional(),
});

export type ForecastRequestInput = z.infer<typeof forecastRequestSchema>;
export type StockoutRequestInput = z.infer<typeof stockoutRequestSchema>;
export type ReplenishmentRequestInput = z.infer<typeof replenishmentRequestSchema>;
