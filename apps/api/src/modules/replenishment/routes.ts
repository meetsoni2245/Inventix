import { Router } from 'express';
import * as controller from './controller';
import { sqlite } from '../../db';
import { createRequireOrganizationContext } from '../../middleware/organization-context';

const router = Router();
router.use(createRequireOrganizationContext(sqlite));

router.get('/suggestions', controller.getReplenishmentSuggestions);
router.get('/product/:productId', controller.getReplenishmentsByProductId);
router.get('/:id', controller.getReplenishmentById);
router.get('/', controller.getReplenishments);
router.post('/', controller.createReplenishment);
router.patch('/:id', controller.updateReplenishment);
router.delete('/:id', controller.deleteReplenishment);

export default router;
