import { Router } from 'express';
import inventoryRouter from '../modules/inventory/routes';
import productsRouter from '../modules/products/routes';
import salesRouter from '../modules/sales/routes';

const router = Router();

router.use('/inventory', inventoryRouter);
router.use('/products', productsRouter);
router.use('/sales', salesRouter);

export default router;
