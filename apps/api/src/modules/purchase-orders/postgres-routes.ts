import { Router, type NextFunction, type Request, type Response } from 'express';
import type { OrganizationRequest } from '../../middleware/organization-context';
import type { OrganizationAccessContext } from '../organizations/postgres';
import { NotFoundError } from '../../utils/errors';
import {
    createPurchaseOrderSchema,
    postgresReceivePurchaseOrderSchema,
    postgresUpdatePurchaseOrderSchema,
} from './schema';
import type { PostgresPurchaseOrderService } from './postgres';

function requireOrganization(req: Request): OrganizationAccessContext {
    const organization = (req as OrganizationRequest).organization as OrganizationAccessContext | undefined;
    if (!organization) {
        throw new Error('PostgreSQL purchase order route mounted without organization authorization');
    }
    return organization;
}

function requireManager(req: Request, res: Response): boolean {
    const role = requireOrganization(req).role;
    if (role === 'Owner' || role === 'Manager') return true;
    res.status(403).json({ error: { message: 'Forbidden' } });
    return false;
}

function hasReceiptPayload(body: unknown): boolean {
    if (body === undefined || body === null) return false;
    if (typeof body !== 'object' || Array.isArray(body)) return true;
    return Object.keys(body).length > 0;
}

export function createPostgresPurchaseOrderRouter(service: PostgresPurchaseOrderService) {
    const router = Router();

    router.get('/supplier/:supplierId', async (req: Request<{ supplierId: string }>, res, next: NextFunction) => {
        try {
            res.status(200).json(
                await service.findBySupplierId(requireOrganization(req).organizationId, req.params.supplierId)
            );
        } catch (error) {
            next(error);
        }
    });

    router.get('/product/:productId', async (req: Request<{ productId: string }>, res, next: NextFunction) => {
        try {
            res.status(200).json(
                await service.findByProductId(requireOrganization(req).organizationId, req.params.productId)
            );
        } catch (error) {
            next(error);
        }
    });

    router.get('/:id', async (req: Request<{ id: string }>, res, next: NextFunction) => {
        try {
            const purchaseOrder = await service.findById(
                requireOrganization(req).organizationId,
                req.params.id
            );
            if (!purchaseOrder) throw new NotFoundError('Purchase order not found');
            res.status(200).json(purchaseOrder);
        } catch (error) {
            next(error);
        }
    });

    router.get('/', async (req, res, next: NextFunction) => {
        try {
            res.status(200).json(await service.findAll(requireOrganization(req).organizationId));
        } catch (error) {
            next(error);
        }
    });

    router.post('/', async (req, res, next: NextFunction) => {
        if (!requireManager(req, res)) return;
        try {
            const input = createPurchaseOrderSchema.parse(req.body);
            const purchaseOrder = await service.create(requireOrganization(req).organizationId, input);
            res.status(201).json(purchaseOrder);
        } catch (error) {
            next(error);
        }
    });

    router.post('/:id/receive', async (req: Request<{ id: string }>, res, next: NextFunction) => {
        if (!requireManager(req, res)) return;
        try {
            const organization = requireOrganization(req);
            const input = hasReceiptPayload(req.body)
                ? postgresReceivePurchaseOrderSchema.parse(req.body)
                : undefined;
            const purchaseOrder = await service.receive(
                organization.organizationId,
                req.params.id,
                organization.userId,
                input
            );
            res.status(200).json(purchaseOrder);
        } catch (error) {
            next(error);
        }
    });

    router.patch('/:id', async (req: Request<{ id: string }>, res, next: NextFunction) => {
        if (!requireManager(req, res)) return;
        try {
            const input = postgresUpdatePurchaseOrderSchema.parse(req.body);
            const purchaseOrder = await service.update(
                requireOrganization(req).organizationId,
                req.params.id,
                input
            );
            res.status(200).json(purchaseOrder);
        } catch (error) {
            next(error);
        }
    });

    router.delete('/:id', async (req: Request<{ id: string }>, res, next: NextFunction) => {
        if (!requireManager(req, res)) return;
        try {
            const purchaseOrder = await service.remove(
                requireOrganization(req).organizationId,
                req.params.id
            );
            if (!purchaseOrder) throw new NotFoundError('Purchase order not found');
            res.status(200).json(purchaseOrder);
        } catch (error) {
            next(error);
        }
    });

    return router
}
