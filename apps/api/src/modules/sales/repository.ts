// TODO: Sales repository
import { and, eq } from 'drizzle-orm';
import { db, sqlite } from '../../db';
import { products, sales, type NewSale, type Sale } from '../../db/schema';
import { ConflictError, NotFoundError } from '../../utils/errors';
import type { OrganizationAccessContext } from '../organizations/repository';

export async function findAll(organizationId: string): Promise<Sale[]> {
  const rows = await db
    .select({ sale: sales })
    .from(sales)
    .innerJoin(products, eq(sales.productId, products.id))
    .where(eq(products.organizationId, organizationId));

  return rows.map(({ sale }) => sale);
}

export async function findById(id: string, organizationId: string): Promise<Sale | undefined> {
  const [row] = await db
    .select({ sale: sales })
    .from(sales)
    .innerJoin(products, eq(sales.productId, products.id))
    .where(and(eq(sales.id, id), eq(products.organizationId, organizationId)));

  return row?.sale;
}

export async function findByProductId(
  productId: string,
  organizationId: string
): Promise<Sale[]> {
  const rows = await db
    .select({ sale: sales })
    .from(sales)
    .innerJoin(products, eq(sales.productId, products.id))
    .where(and(eq(sales.productId, productId), eq(products.organizationId, organizationId)));

  return rows.map(({ sale }) => sale);
}

export async function create(
  data: NewSale,
  organization: OrganizationAccessContext
): Promise<Sale> {
  let createdSale: Sale | undefined;

  const transaction = sqlite.transaction(() => {
    const product = db
      .select({ id: products.id })
      .from(products)
      .where(
        and(
          eq(products.id, data.productId),
          eq(products.organizationId, organization.organizationId)
        )
      )
      .get();

    if (!product) {
      throw new NotFoundError(`Product with ID '${data.productId}' not found`);
    }

    createdSale = db.insert(sales).values(data).returning().get();
    if (!createdSale) {
      throw new ConflictError('Sale could not be created');
    }
  });

  transaction();

  return createdSale!;
}
