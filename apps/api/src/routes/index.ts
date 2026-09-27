import { Router } from 'express';
import inventoryRouter from '../modules/inventory/routes';
import productsRouter from '../modules/products/routes';
import salesRouter from '../modules/sales/routes';
import stockEventsRouter from '../modules/stock-events/routes';
import suppliersRouter from '../modules/suppliers/routes';
import purchaseOrdersRouter from '../modules/purchase-orders/routes';
import authRouter from '../modules/auth/routes';
import { authenticate } from '../middleware/auth';
import usersRouter from '../modules/users/routes';
import returnsRouter from '../modules/returns/routes';

const router = Router();

router.use('/inventory', authenticate, inventoryRouter);
router.use('/products', authenticate, productsRouter);
router.use('/sales', authenticate, salesRouter);
router.use('/stock-events', authenticate, stockEventsRouter);
router.use('/suppliers', authenticate, suppliersRouter);
router.use('/purchase-orders', authenticate, purchaseOrdersRouter);
router.use('/returns', authenticate, returnsRouter);
router.use('/auth', authRouter);
router.use('/users', authenticate, usersRouter);

export default router;
