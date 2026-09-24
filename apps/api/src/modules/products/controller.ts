import type { NextFunction, Request, Response } from 'express';
import * as service from './service';

export async function getProducts(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const products = await service.getProducts();
    res.status(200).json(products);
  } catch (error) {
    next(error);
  }
}

export async function getProductById(
  req: Request<{ id: string }>,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const product = await service.getProductById(req.params.id);
    res.status(200).json(product);
  } catch (error) {
    next(error);
  }
}

export async function getProductBySku(
  req: Request<{ sku: string }>,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const product = await service.getProductBySku(req.params.sku);
    res.status(200).json(product);
  } catch (error) {
    next(error);
  }
}

export async function getProductByBarcode(
  req: Request<{ barcode: string }>,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const product = await service.getProductByBarcode(req.params.barcode);
    res.status(200).json(product);
  } catch (error) {
    next(error);
  }
}

export async function createProduct(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const product = await service.createProduct(req.body);
    res.status(201).json(product);
  } catch (error) {
    next(error);
  }
}

export async function updateProduct(
  req: Request<{ id: string }>,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const product = await service.updateProduct(req.params.id, req.body);
    res.status(200).json(product);
  } catch (error) {
    next(error);
  }
}

export async function deleteProduct(
  req: Request<{ id: string }>,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const product = await service.deleteProduct(req.params.id);
    res.status(200).json(product);
  } catch (error) {
    next(error);
  }
}
