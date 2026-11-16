import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  canManageProducts,
  createProductAndReload,
  filterProducts,
  getVisibleProductsState,
  isAuthorizationError,
  isCurrentProductsRequest,
  loadProductsPageData,
  parseUnitPriceInCents,
  validateProductForm,
  type OrganizationProductsState,
} from "../src/pages/products/products-page-state";
import { ApiError } from "../src/lib/api";
import type { CreateProductInput, InventoryItem, Product } from "../src/types";

function product(id: string): Product {
  return {
    id,
    name: `Product ${id}`,
    sku: `SKU-${id}`,
    description: null,
    category: null,
    barcode: null,
    unitPriceInCents: 1250,
    createdAt: "",
    updatedAt: "",
  };
}

function inventory(productId: string): InventoryItem {
  return {
    id: `inventory-${productId}`,
    productId,
    quantity: 5,
    reservedQuantity: 2,
    reorderLevel: 1,
    createdAt: "",
    updatedAt: "",
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function state(
  organizationId: string,
  products: Product[],
): OrganizationProductsState {
  return {
    organizationId,
    products,
    inventory: [],
    inventoryError: null,
    inventoryAuthorizationError: false,
    isLoading: false,
    productsError: null,
    productsAuthorizationError: false,
  };
}

describe("products page organization and form state", () => {
  it("filters the organization catalogue by name, SKU, barcode, or category", () => {
    const coffee = { ...product("coffee"), name: "Arabica Coffee", category: "Drinks", barcode: "100123" };
    const tea = { ...product("tea"), name: "Green Tea", category: "Drinks", barcode: "200456" };

    assert.deepEqual(filterProducts([coffee, tea], "  arabica "), [coffee]);
    assert.deepEqual(filterProducts([coffee, tea], "SKU-tea"), [tea]);
    assert.deepEqual(filterProducts([coffee, tea], "100123"), [coffee]);
    assert.deepEqual(filterProducts([coffee, tea], "drinks"), [coffee, tea]);
    assert.deepEqual(filterProducts([coffee, tea], "missing"), []);
  });

  it("only requests products and inventory for the supplied organization", async () => {
    const requests: string[] = [];
    const loaded = await loadProductsPageData(
      "org-b",
      async (organizationId) => {
        requests.push(`products:${organizationId}`);
        return [product("b")];
      },
      async (organizationId) => {
        requests.push(`inventory:${organizationId}`);
        return [inventory("b")];
      },
    );

    assert.deepEqual(requests, ["products:org-b", "inventory:org-b"]);
    assert.deepEqual(loaded.products.map(({ id }) => id), ["b"]);
    assert.deepEqual(loaded.inventory?.map(({ productId }) => productId), ["b"]);
  });

  it("hides data when the verified organization changes or context is invalid", () => {
    const organizationA = state("org-a", [product("a")]);

    assert.equal(getVisibleProductsState(organizationA, "ready", "org-b"), null);
    assert.equal(getVisibleProductsState(organizationA, "loading", "org-a"), null);
    assert.equal(getVisibleProductsState(organizationA, "none", null), null);
    assert.equal(
      getVisibleProductsState(organizationA, "ready", "org-a")?.products[0].id,
      "a",
    );
  });

  it("ignores delayed responses and old A responses after A-to-B-to-A switching", async () => {
    let latestRequestId = 1;
    let currentState: OrganizationProductsState | null = state("org-a", []);
    const oldA = deferred<Product[]>();
    const currentA = deferred<Product[]>();
    const commit = (
      requestId: number,
      organizationId: string,
      response: Promise<Product[]>,
    ) =>
      response.then((products) => {
        if (isCurrentProductsRequest(requestId, latestRequestId)) {
          currentState = state(organizationId, products);
        }
      });

    const oldACommit = commit(1, "org-a", oldA.promise);
    latestRequestId = 2;
    currentState = state("org-b", []);
    latestRequestId = 3;
    currentState = state("org-a", []);
    const currentACommit = commit(3, "org-a", currentA.promise);

    oldA.resolve([product("stale-a")]);
    await oldACommit;
    assert.deepEqual(currentState?.products, []);

    currentA.resolve([product("current-a")]);
    await currentACommit;
    assert.deepEqual(currentState?.products.map(({ id }) => id), ["current-a"]);
  });

  it("converts rupees to integer paise and rejects invalid precision", () => {
    assert.equal(parseUnitPriceInCents("12"), 1200);
    assert.equal(parseUnitPriceInCents("12.5"), 1250);
    assert.equal(parseUnitPriceInCents("0.01"), 1);
    assert.equal(parseUnitPriceInCents("-1"), null);
    assert.equal(parseUnitPriceInCents("1.234"), null);
    assert.equal(parseUnitPriceInCents("90071992547410"), null);
  });

  it("validates required fields and trims optional product metadata", () => {
    const invalid = validateProductForm({
      name: " ",
      sku: "",
      unitPrice: "1.999",
      description: "",
      category: "",
      barcode: "",
    });
    assert.equal(invalid.input, null);
    assert.deepEqual(Object.keys(invalid.errors ?? {}).sort(), [
      "name",
      "sku",
      "unitPrice",
    ]);

    const valid = validateProductForm({
      name: "  Mug ",
      sku: " M-1 ",
      unitPrice: "10.5",
      description: "  Ceramic  ",
      category: "  Home  ",
      barcode: " ",
    });
    assert.deepEqual(valid, {
      input: {
        name: "Mug",
        sku: "M-1",
        unitPriceInCents: 1050,
        description: "Ceramic",
        category: "Home",
      },
      errors: null,
    });
  });

  it("limits the create action to Owner and Manager memberships", () => {
    assert.equal(canManageProducts("Owner"), true);
    assert.equal(canManageProducts("Manager"), true);
    assert.equal(canManageProducts("Staff"), false);
  });

  it("creates once then refreshes catalogue and inventory for the same organization", async () => {
    const calls: string[] = [];
    const input: CreateProductInput = {
      name: "New item",
      sku: "NEW-1",
      unitPriceInCents: 100,
    };
    const result = await createProductAndReload(
      "org-a",
      input,
      async (organizationId, submitted) => {
        calls.push(`create:${organizationId}:${submitted.sku}`);
        return product("new");
      },
      async (organizationId) => {
        calls.push(`reload:${organizationId}`);
        return {
          products: [product("new")],
          inventory: [inventory("new")],
          inventoryError: null,
          inventoryAuthorizationError: false,
        };
      },
    );

    assert.deepEqual(calls, ["create:org-a:NEW-1", "reload:org-a"]);
    assert.equal(result.product.id, "new");
    assert.equal(result.refreshedData?.products[0].id, "new");
    assert.equal(result.refreshError, null);
  });

  it("reports catalogue refresh failure after a successful creation and does not retry create", async () => {
    let createCount = 0;
    const result = await createProductAndReload(
      "org-a",
      { name: "New item", sku: "NEW-1", unitPriceInCents: 100 },
      async () => {
        createCount += 1;
        return product("new");
      },
      async () => {
        throw new Error("refresh failed");
      },
    );

    assert.equal(createCount, 1);
    assert.equal(result.product.id, "new");
    assert.equal(result.refreshedData, null);
    assert.match(String(result.refreshError), /refresh failed/);
  });

  it("keeps stock unavailable rather than fabricating a zero when inventory loading fails", async () => {
    const loaded = await loadProductsPageData(
      "org-a",
      async () => [product("a")],
      async () => {
        throw new Error("inventory unavailable");
      },
    );

    assert.deepEqual(loaded.products.map(({ id }) => id), ["a"]);
    assert.equal(loaded.inventory, null);
    assert.equal(loaded.inventoryError, "inventory unavailable");
  });

  it("classifies authorization failures explicitly", async () => {
    assert.equal(isAuthorizationError(new ApiError("Access denied", 403)), true);
    assert.equal(isAuthorizationError(new ApiError("Unavailable", 503)), false);
    await assert.rejects(
      loadProductsPageData(
        "org-a",
        async () => {
          throw new ApiError("Access denied", 401);
        },
        async () => [],
      ),
      /Access denied/,
    );
  });
});
