import { Router } from 'express';
import { sqlite } from '../../db';
import { createRequireOrganizationContext } from '../../middleware/organization-context';
import * as controller from './controller';

const router = Router();
const requireOrganizationContext = createRequireOrganizationContext(sqlite);

// All routes require organization context
router.use(requireOrganizationContext);

router.get('/transactions/:id', controller.getSaleTransactionById);
router.post('/checkout', controller.checkout);
router.get('/product/:productId', controller.getSalesByProductId);
router.get('/:id', controller.getSaleById);

router.get('/', controller.getSales);
router.post('/', controller.createSale);

export default router;