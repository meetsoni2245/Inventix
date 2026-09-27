// TODO: Inventory controller
import type { NextFunction, Request, Response } from 'express';
import * as service from './service';

export async function getInventory(
  _req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const inventory = await service.getInventory();
    res.status(200).json(inventory);
  } catch (error) {
    next(error);
  }
}

export async function getInventoryById(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const inventory = await service.getInventoryById(String(req.params.id));
    res.status(200).json(inventory);
  } catch (error) {
    next(error);
  }
}

export async function getInventoryByProductId(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const inventory = await service.getInventoryByProductId(String(req.params.productId));
    res.status(200).json(inventory);
  } catch (error) {
    next(error);
  }
}

export async function createInventory(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const inventory = await service.createInventory(req.body);
    res.status(201).json(inventory);
  } catch (error) {
    next(error);
  }
}

export async function updateInventory(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const inventory = await service.updateInventory(String(req.params.id), req.body);
    res.status(200).json(inventory);
  } catch (error) {
    next(error);
  }
}

export async function deleteInventory(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const inventory = await service.deleteInventory(String(req.params.id));
    res.status(200).json(inventory);
  } catch (error) {
    next(error);
  }
}
