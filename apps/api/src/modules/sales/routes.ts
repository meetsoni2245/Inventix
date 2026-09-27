// TODO: Sales routes
import { Router } from 'express';
import * as controller from './controller';

const router = Router();

router.get('/product/:productId', controller.getSalesByProductId);
router.get('/:id', controller.getSaleById);

router.get('/', controller.getSales);
router.post('/', controller.createSale);

export default router;
