// TODO: Purchase-orders controller
import type { NextFunction, Request, Response } from 'express';
import {
  createPurchaseOrderSchema,
  updatePurchaseOrderSchema,
} from './schema';
import * as service from './service';

export async function getPurchaseOrders(
  _req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const purchaseOrders = await service.getPurchaseOrders();
    res.status(200).json(purchaseOrders);
  } catch (error) {
    next(error);
  }
}

export async function getPurchaseOrderById(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const purchaseOrder = await service.getPurchaseOrderById(String(req.params.id));
    res.status(200).json(purchaseOrder);
  } catch (error) {
    next(error);
  }
}

export async function getPurchaseOrdersBySupplierId(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const purchaseOrders = await service.getPurchaseOrdersBySupplierId(
      String(req.params.supplierId)
    );
    res.status(200).json(purchaseOrders);
  } catch (error) {
    next(error);
  }
}

export async function getPurchaseOrdersByProductId(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const purchaseOrders = await service.getPurchaseOrdersByProductId(String(req.params.productId));
    res.status(200).json(purchaseOrders);
  } catch (error) {
    next(error);
  }
}

export async function createPurchaseOrder(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const input = createPurchaseOrderSchema.parse(req.body);
    const purchaseOrder = await service.createPurchaseOrder(input);
    res.status(201).json(purchaseOrder);
  } catch (error) {
    next(error);
  }
}

export async function updatePurchaseOrder(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const input = updatePurchaseOrderSchema.parse(req.body);
    const purchaseOrder = await service.updatePurchaseOrder(String(req.params.id), input);
    res.status(200).json(purchaseOrder);
  } catch (error) {
    next(error);
  }
}

export async function receivePurchaseOrder(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const purchaseOrder = await service.receivePurchaseOrder(String(req.params.id));
    res.status(200).json(purchaseOrder);
  } catch (error) {
    next(error);
  }
}

export async function deletePurchaseOrder(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const purchaseOrder = await service.deletePurchaseOrder(String(req.params.id));
    res.status(200).json(purchaseOrder);
  } catch (error) {
    next(error);
  }
}
