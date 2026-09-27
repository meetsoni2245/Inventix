import { Router } from 'express';
import inventoryRouter from '../modules/inventory/routes';
import productsRouter from '../modules/products/routes';
import salesRouter from '../modules/sales/routes';
import stockEventsRouter from '../modules/stock-events/routes';
import suppliersRouter from '../modules/suppliers/routes';
import purchaseOrdersRouter from '../modules/purchase-orders/routes';

const router = Router();

router.use('/inventory', inventoryRouter);
router.use('/products', productsRouter);
router.use('/sales', salesRouter);
router.use('/stock-events', stockEventsRouter);
router.use('/suppliers', suppliersRouter);
router.use('/purchase-orders', purchaseOrdersRouter);

export default router;
