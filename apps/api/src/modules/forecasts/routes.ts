// TODO: Forecasts routes
import { Router } from 'express';
import * as controller from './controller';

const router = Router();

router.get('/product/:productId', controller.getForecastsByProductId);
router.get('/:id', controller.getForecastById);
router.get('/', controller.getForecasts);
router.post('/', controller.createForecast);
router.delete('/:id', controller.deleteForecast);

export default router;