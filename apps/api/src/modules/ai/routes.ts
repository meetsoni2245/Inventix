import { Router } from 'express';
import * as controller from './controller';

const router = Router();

router.post('/forecast/:productId', controller.getProductForecast);
router.post('/stockout/:productId', controller.getProductStockout);
router.post('/replenishment/:productId', controller.getProductReplenishment);

export default router;
