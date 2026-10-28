import { z } from 'zod';
import type { OrganizationAccessContext } from '../organizations/repository';
import type { Product } from '../../db/schema';
import { createProductSchema, updateProductSchema } from './schema';

export interface OrganizationProductPersistence {
  // Implementations must constrain every read and mutation by this organization ID.
  findAll(organizationId: string): Promise<Product[]>;
  findById(organizationId: string, productId: string): Promise<Product | undefined>;
  findBySku(organizationId: string, sku: string): Promise<Product | undefined>;
  findByBarcode(organizationId: string, barcode: string): Promise<Product | undefined>;
  create(organizationId: string, data: z.infer<typeof createProductSchema>): Promise<Product>;
  update(
    organizationId: string,
    productId: string,
    data: z.infer<typeof updateProductSchema>
  ): Promise<Product | undefined>;
  delete(organizationId: string, productId: string): Promise<Product | undefined>;
}

const organizationIdSchema = z.string().trim().min(1);
const productIdSchema = z.string().trim().min(1);

function requireOrganizationId(context: OrganizationAccessContext): string {
  return organizationIdSchema.parse(context.organizationId);
}

export function createTenantProductRepository(persistence: OrganizationProductPersistence) {
  return {
    findAll(context: OrganizationAccessContext): Promise<Product[]> {
      return persistence.findAll(requireOrganizationId(context));
    },

    findById(context: OrganizationAccessContext, productId: string): Promise<Product | undefined> {
      return persistence.findById(requireOrganizationId(context), productIdSchema.parse(productId));
    },

    findBySku(context: OrganizationAccessContext, sku: string): Promise<Product | undefined> {
      return persistence.findBySku(requireOrganizationId(context), productIdSchema.parse(sku));
    },

    findByBarcode(
      context: OrganizationAccessContext,
      barcode: string
    ): Promise<Product | undefined> {
      return persistence.findByBarcode(
        requireOrganizationId(context),
        productIdSchema.parse(barcode)
      );
    },

    create(context: OrganizationAccessContext, input: unknown): Promise<Product> {
      return persistence.create(requireOrganizationId(context), createProductSchema.parse(input));
    },

    update(
      context: OrganizationAccessContext,
      productId: string,
      input: unknown
    ): Promise<Product | undefined> {
      return persistence.update(
        requireOrganizationId(context),
        productIdSchema.parse(productId),
        updateProductSchema.parse(input)
      );
    },

    delete(context: OrganizationAccessContext, productId: string): Promise<Product | undefined> {
      return persistence.delete(requireOrganizationId(context), productIdSchema.parse(productId));
    },
  };
}
