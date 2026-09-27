// TODO: Sales controller
import type { NextFunction, Request, Response } from 'express';
import * as service from './service';

export async function getSales(_req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const sales = await service.getSales();
    res.status(200).json(sales);
  } catch (error) {
    next(error);
  }
}

export async function getSaleById(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const sale = await service.getSaleById(String(req.params.id));
    res.status(200).json(sale);
  } catch (error) {
    next(error);
  }
}

export async function getSalesByProductId(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const sales = await service.getSalesByProductId(String(req.params.productId));
    res.status(200).json(sales);
  } catch (error) {
    next(error);
  }
}

export async function createSale(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const sale = await service.createSale(req.body);
    res.status(201).json(sale);
  } catch (error) {
    next(error);
  }
}
