// TODO: Users routes
import { Router } from 'express';
import { authorizeRoles } from '../../middleware/auth';
import * as controller from './controller';

const router = Router();

router.get('/me', controller.getCurrentUser);
router.patch('/me', controller.updateCurrentUser);
router.get('/', authorizeRoles('admin'), controller.getUsers);
router.get('/:id', controller.getUserById);
router.patch('/:id', controller.updateUser);
router.delete('/:id', authorizeRoles('admin'), controller.deleteUser);

export default router;
