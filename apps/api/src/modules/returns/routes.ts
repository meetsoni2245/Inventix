import { Router, type RequestHandler } from 'express';
import * as controller from './controller';
import { sqlite } from '../../db';
import { createRequireOrganizationContext } from '../../middleware/organization-context';
import type { OrganizationRequest } from '../../middleware/organization-context';
import { ForbiddenError } from '../../utils/errors';

const router = Router();
router.use(createRequireOrganizationContext(sqlite));
const requireManager: RequestHandler = (req, _res, next) => {
  const role = (req as OrganizationRequest).organization?.role;
  if (role !== 'Owner' && role !== 'Manager') {
    next(new ForbiddenError());
    return;
  }
  next();
};

router.get('/product/:productId', controller.getReturnsByProductId);
router.get('/:id', controller.getReturnById);
router.get('/', controller.getReturns);
router.post('/', controller.createReturn);
router.patch('/:id', requireManager, controller.updateReturn);
router.delete('/:id', requireManager, controller.deleteReturn);

export default router;
