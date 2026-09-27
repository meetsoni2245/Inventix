// TODO: Suppliers routes
import { Router } from 'express';
import * as controller from './controller';

const router = Router();

router.get('/:id', controller.getSupplierById);

router.get('/', controller.getSuppliers);
router.post('/', controller.createSupplier);
router.patch('/:id', controller.updateSupplier);
router.delete('/:id', controller.deleteSupplier);

export default router;
