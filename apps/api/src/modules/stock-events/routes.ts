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

router.get('/product/:productId', controller.getStockEventsByProductId);
router.get('/:id', controller.getStockEventById);

router.get('/', controller.getStockEvents);
router.post('/', requireManager, controller.createStockEvent);

export default router;
