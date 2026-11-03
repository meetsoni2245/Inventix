import { Router } from 'express';
import { sqlite } from '../../db';
import { createRequireOrganizationContext } from '../../middleware/organization-context';
import * as controller from './controller';

const router = Router();
const requireOrganizationContext = createRequireOrganizationContext(sqlite);

// All routes require organization context
router.use(requireOrganizationContext);

router.post('/forecast/:productId', controller.getProductForecast);
router.post('/stockout/:productId', controller.getProductStockout);
router.post('/replenishment/:productId', controller.getProductReplenishment);

export default router;
