// TODO: Users routes
import { Router } from 'express';
import { authorizeRoles } from '../../middleware/auth';
import * as controller from './controller';

const router = Router();

router.use(authorizeRoles('staff'));

router.get('/:id', controller.getUserById);
router.get('/', controller.getUsers);
router.patch('/:id', controller.updateUser);
router.delete('/:id', controller.deleteUser);

export default router;
