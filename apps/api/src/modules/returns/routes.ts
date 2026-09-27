// TODO: Returns routes
import { Router } from 'express';
import * as controller from './controller';

const router = Router();

router.get('/product/:productId', controller.getReturnsByProductId);
router.get('/:id', controller.getReturnById);
router.get('/', controller.getReturns);
router.post('/', controller.createReturn);
router.patch('/:id', controller.updateReturn);
router.delete('/:id', controller.deleteReturn);

export default router;
