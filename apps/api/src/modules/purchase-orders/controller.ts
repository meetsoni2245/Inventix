import type { NextFunction, Request, Response } from 'express';
import type { OrganizationRequest } from '../../middleware/organization-context';
import type { OrganizationAccessContext } from '../organizations/repository';
import { NotFoundError } from '../../utils/errors';
import {
  createPurchaseOrderSchema,
  updatePurchaseOrderSchema,
  receivePurchaseOrderSchema,
} from './schema';
import type { PurchaseOrderService } from './service-factory';

function getOrganizationContext(req: Request): OrganizationAccessContext {
  const organization = (req as OrganizationRequest).organization;
  if (!organization) {
    throw new NotFoundError('Organization not found');
  }
  return organization;
}

export function createPurchaseOrderController(
  service: PurchaseOrderService
) {
  return {
    async getPurchaseOrders(req: Request, res: Response, next: NextFunction): Promise<void> {
      try {
        const purchaseOrders = await service.getPurchaseOrders(getOrganizationContext(req));
        res.status(200).json(purchaseOrders);
      } catch (error) {
        next(error);
      }
    },

    async getPurchaseOrderById(
      req: Request,
      res: Response,
      next: NextFunction
    ): Promise<void> {
      try {
        const purchaseOrder = await service.getPurchaseOrderById(
          String(req.params.id),
          getOrganizationContext(req)
        );
        res.status(200).json(purchaseOrder);
      } catch (error) {
        next(error);
      }
    },

    async getPurchaseOrdersBySupplierId(
      req: Request,
      res: Response,
      next: NextFunction
    ): Promise<void> {
      try {
        const purchaseOrders = await service.getPurchaseOrdersBySupplierId(
          String(req.params.supplierId),
          getOrganizationContext(req)
        );
        res.status(200).json(purchaseOrders);
      } catch (error) {
        next(error);
      }
    },

    async getPurchaseOrdersByProductId(
      req: Request,
      res: Response,
      next: NextFunction
    ): Promise<void> {
      try {
        const purchaseOrders = await service.getPurchaseOrdersByProductId(
          String(req.params.productId),
          getOrganizationContext(req)
        );
        res.status(200).json(purchaseOrders);
      } catch (error) {
        next(error);
      }
    },

    async createPurchaseOrder(req: Request, res: Response, next: NextFunction): Promise<void> {
      try {
        const input = createPurchaseOrderSchema.parse(req.body);
        const purchaseOrder = await service.createPurchaseOrder(
          input,
          getOrganizationContext(req)
        );
        res.status(201).json(purchaseOrder);
      } catch (error) {
        next(error);
      }
    },

    async updatePurchaseOrder(req: Request, res: Response, next: NextFunction): Promise<void> {
      try {
        const input = updatePurchaseOrderSchema.parse(req.body);
        const purchaseOrder = await service.updatePurchaseOrder(
          String(req.params.id),
          input,
          getOrganizationContext(req)
        );
        res.status(200).json(purchaseOrder);
      } catch (error) {
        next(error);
      }
    },

    async receivePurchaseOrder(req: Request, res: Response, next: NextFunction): Promise<void> {
      try {
        const input = req.body && Object.keys(req.body).length > 0
          ? receivePurchaseOrderSchema.parse(req.body)
          : undefined;
        const purchaseOrder = await service.receivePurchaseOrder(
          String(req.params.id),
          getOrganizationContext(req),
          input
        );
        res.status(200).json(purchaseOrder);
      } catch (error) {
        next(error);
      }
    },

    async deletePurchaseOrder(req: Request, res: Response, next: NextFunction): Promise<void> {
      try {
        const purchaseOrder = await service.deletePurchaseOrder(
          String(req.params.id),
          getOrganizationContext(req)
        );
        res.status(200).json(purchaseOrder);
      } catch (error) {
        next(error);
      }
    },
  };
}
