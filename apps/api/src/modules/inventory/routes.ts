// TODO: Inventory routes
import { Router } from 'express';
import * as controller from './controller';

const router = Router();

router.get('/product/:productId', controller.getInventoryByProductId);
router.get('/:id', controller.getInventoryById);

router.get('/', controller.getInventory);
router.post('/', controller.createInventory);
router.patch('/:id', controller.updateInventory);
router.delete('/:id', controller.deleteInventory);

export default router;
