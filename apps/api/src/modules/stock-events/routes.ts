// TODO: Stock-events routes
import { Router } from 'express';
import * as controller from './controller';

const router = Router();

router.get('/product/:productId', controller.getStockEventsByProductId);
router.get('/:id', controller.getStockEventById);

router.get('/', controller.getStockEvents);
router.post('/', controller.createStockEvent);

export default router;
