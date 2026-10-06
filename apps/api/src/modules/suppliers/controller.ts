// TODO: Suppliers controller
import type { NextFunction, Request, Response } from 'express';
import { createSupplierSchema, updateSupplierSchema } from './schema';
import * as service from './service';

export async function getSuppliers(
  _req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const suppliers = await service.getSuppliers();
    res.status(200).json(suppliers);
  } catch (error) {
    next(error);
  }
}

export async function getSupplierById(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const supplier = await service.getSupplierById(String(req.params.id));
    res.status(200).json(supplier);
  } catch (error) {
    next(error);
  }
}

export async function createSupplier(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const input = createSupplierSchema.parse(req.body);
    const supplier = await service.createSupplier(input);
    res.status(201).json(supplier);
  } catch (error) {
    next(error);
  }
}

export async function updateSupplier(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const input = updateSupplierSchema.parse(req.body);
    const supplier = await service.updateSupplier(String(req.params.id), input);
    res.status(200).json(supplier);
  } catch (error) {
    next(error);
  }
}

export async function deleteSupplier(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const supplier = await service.deleteSupplier(String(req.params.id));
    res.status(200).json(supplier);
  } catch (error) {
    next(error);
  }
}
