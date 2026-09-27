// TODO: Users routes
import { Router } from 'express';
import * as controller from './controller';

const router = Router();

router.get('/:id', controller.getUserById);
router.get('/', controller.getUsers);
router.patch('/:id', controller.updateUser);
router.delete('/:id', controller.deleteUser);

export default router;
