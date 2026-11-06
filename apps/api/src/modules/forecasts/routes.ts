import { Router } from 'express';
import * as controller from './controller';
import { sqlite } from '../../db';
import { createRequireOrganizationContext } from '../../middleware/organization-context';

const router = Router();
router.use(createRequireOrganizationContext(sqlite));

router.get('/product/:productId', controller.getForecastsByProductId);
router.get('/:id', controller.getForecastById);
router.get('/', controller.getForecasts);
router.post('/', controller.createForecast);
router.delete('/:id', controller.deleteForecast);

export default router;
