// TODO: Forecasts schema
import { z } from 'zod';

export const createForecastSchema = z.object({
    productId: z.string().uuid('Product ID must be a valid UUID'),
    forecastDate: z.string().min(1, 'Forecast date must not be empty'),
    predictedQuantity: z
        .number()
        .int('Predicted quantity must be an integer')
        .min(0, 'Predicted quantity must be >= 0'),
    modelName: z.string().min(1, 'Model name must not be empty'),
    confidence: z
        .number()
        .min(0, 'Confidence must be >= 0')
        .max(1, 'Confidence must be <= 1')
        .optional(),
});

export type CreateForecastInput = z.infer<typeof createForecastSchema>;