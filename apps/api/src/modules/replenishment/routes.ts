// TODO: Replenishment routes
import { Router } from 'express';
import * as controller from './controller';

const router = Router();

router.get('/product/:productId', controller.getReplenishmentsByProductId);
router.get('/:id', controller.getReplenishmentById);
router.get('/', controller.getReplenishments);
router.post('/', controller.createReplenishment);
router.patch('/:id', controller.updateReplenishment);
router.delete('/:id', controller.deleteReplenishment);

export default router;