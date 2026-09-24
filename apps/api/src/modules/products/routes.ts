import { Router } from 'express';
import * as controller from './controller';

const router = Router();

// Specific lookup routes must be declared before the generic /:id route
router.get('/sku/:sku', controller.getProductBySku);
router.get('/barcode/:barcode', controller.getProductByBarcode);
router.get('/id/:id', controller.getProductById);

router.get('/', controller.getProducts);
router.post('/', controller.createProduct);
router.patch('/:id', controller.updateProduct);
router.delete('/:id', controller.deleteProduct);

export default router;
