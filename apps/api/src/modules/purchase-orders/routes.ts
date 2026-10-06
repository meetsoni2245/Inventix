// TODO: Purchase-orders routes
import { Router } from 'express';
import * as controller from './controller';

const router = Router();

router.get('/supplier/:supplierId', controller.getPurchaseOrdersBySupplierId);
router.get('/product/:productId', controller.getPurchaseOrdersByProductId);
router.get('/:id', controller.getPurchaseOrderById);

router.get('/', controller.getPurchaseOrders);
router.post('/', controller.createPurchaseOrder);
router.post('/:id/receive', controller.receivePurchaseOrder);
router.patch('/:id', controller.updatePurchaseOrder);
router.delete('/:id', controller.deletePurchaseOrder);

export default router;
