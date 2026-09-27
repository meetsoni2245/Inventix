import { Router } from 'express';
import productsRouter from '../modules/products/routes';
import inventoryRouter from '../modules/inventory/routes';

const router = Router();

router.use('/products', productsRouter);
router.use('/inventory', inventoryRouter);

export default router;
