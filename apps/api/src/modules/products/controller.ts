import type { NextFunction, Request, Response } from 'express';
import { createProductSchema, updateProductSchema } from './schema';
import * as service from './service';

export async function getProducts(req: Request, res: Response, next: NextFunction): Promise<void> {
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
    const input = createProductSchema.parse(req.body);
    const product = await service.createProduct(input);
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
    const input = updateProductSchema.parse(req.body);
    const product = await service.updateProduct(req.params.id, input);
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
