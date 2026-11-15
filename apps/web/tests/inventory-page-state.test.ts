import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ApiError } from "../src/lib/api";
import {
  canManageInventory,
  getVisibleInventoryState,
  isAuthorizationError,
  isCurrentInventoryRequest,
  loadInventoryPageData,
  updateInventoryRecord,
  validateInventoryEdit,
  type OrganizationInventoryState,
} from "../src/pages/inventory/inventory-page-state";
import type { InventoryItem, Product, UpdateInventoryInput } from "../src/types";

function item(id: string, values: Partial<InventoryItem> = {}): InventoryItem {
  return {
    id,
    productId: `product-${id}`,
    quantity: 10,
    reservedQuantity: 3,
    reorderLevel: 2,
    createdAt: "",
    updatedAt: "",
    ...values,
  };
}

function product(id: string): Product {
  return {
    id,
    name: `Product ${id}`,
    sku: `SKU-${id}`,
    description: null,
    category: null,
    barcode: null,
    unitPriceInCents: 500,
    createdAt: "",
    updatedAt: "",
  };
}

function inventoryState(
  organizationId: string,
  records: InventoryItem[],
): OrganizationInventoryState {
  return {
    organizationId,
    inventory: records,
    products: [],
    isLoading: false,
    error: null,
    authorizationError: false,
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

describe("inventory page state and operations", () => {
  it("loads inventory and product details with the verified organization ID", async () => {
    const calls: string[] = [];
    const loaded = await loadInventoryPageData(
      "org-b",
      async (organizationId) => {
        calls.push(`inventory:${organizationId}`);
        return [item("b")];
      },
      async (organizationId) => {
        calls.push(`products:${organizationId}`);
        return [product("product-b")];
      },
    );

    assert.deepEqual(calls, ["inventory:org-b", "products:org-b"]);
    assert.equal(loaded.inventory[0].quantity, 10);
    assert.equal(loaded.products[0].name, "Product product-b");
  });

  it("hides inventory when organization context is missing or changes", () => {
    const orgA = inventoryState("org-a", [item("a")]);

    assert.equal(getVisibleInventoryState(orgA, "ready", "org-b"), null);
    assert.equal(getVisibleInventoryState(orgA, "loading", "org-a"), null);
    assert.equal(getVisibleInventoryState(orgA, "unauthorized", "org-a"), null);
    assert.equal(getVisibleInventoryState(orgA, "none", null), null);
    assert.equal(
      getVisibleInventoryState(orgA, "ready", "org-a")?.inventory[0].id,
      "a",
    );
  });

  it("ignores delayed responses from prior selections, including A-to-B-to-A", async () => {
    let requestId = 1;
    let state: OrganizationInventoryState | null = inventoryState("org-a", []);
    const firstA = deferred<InventoryItem[]>();
    const latestA = deferred<InventoryItem[]>();
    const commit = (
      responseId: number,
      organizationId: string,
      response: Promise<InventoryItem[]>,
    ) =>
      response.then((records) => {
        if (isCurrentInventoryRequest(responseId, requestId)) {
          state = inventoryState(organizationId, records);
        }
      });
    const oldResponse = commit(1, "org-a", firstA.promise);

    requestId = 2;
    state = inventoryState("org-b", []);
    requestId = 3;
    state = inventoryState("org-a", []);
    const latestResponse = commit(3, "org-a", latestA.promise);
    firstA.resolve([item("stale")]);
    await oldResponse;
    assert.deepEqual(state?.inventory, []);

    latestA.resolve([item("current")]);
    await latestResponse;
    assert.deepEqual(state?.inventory.map(({ id }) => id), ["current"]);
  });

  it("validates whole non-negative values and preserves reserved stock invariant", () => {
    assert.deepEqual(
      validateInventoryEdit({
        quantity: "12",
        reservedQuantity: "4",
        reorderLevel: "2",
      }),
      {
        input: { quantity: 12, reservedQuantity: 4, reorderLevel: 2 },
        errors: null,
      },
    );
    assert.equal(
      validateInventoryEdit({
        quantity: "2",
        reservedQuantity: "3",
        reorderLevel: "0",
      }).errors?.reservedQuantity,
      "Reserved quantity cannot exceed quantity.",
    );
    assert.equal(
      validateInventoryEdit({
        quantity: "-1",
        reservedQuantity: "0",
        reorderLevel: "1.5",
      }).input,
      null,
    );
    assert.equal(
      validateInventoryEdit({
        quantity: "9007199254740992",
        reservedQuantity: "0",
        reorderLevel: "0",
      }).input,
      null,
    );
  });

  it("allows edit controls only for Owner and Manager roles", () => {
    assert.equal(canManageInventory("Owner"), true);
    assert.equal(canManageInventory("Manager"), true);
    assert.equal(canManageInventory("Staff"), false);
  });

  it("passes tenant, record ID and validated values to the existing PATCH operation", async () => {
    const calls: Array<[string, string, UpdateInventoryInput]> = [];
    const input = { quantity: 12, reservedQuantity: 4, reorderLevel: 3 };
    const updated = await updateInventoryRecord(
      "org-b",
      "inventory-b",
      input,
      async (organizationId, inventoryId, body) => {
        calls.push([organizationId, inventoryId, body]);
        return item(inventoryId, body);
      },
    );

    assert.deepEqual(calls, [["org-b", "inventory-b", input]]);
    assert.equal(updated.quantity - updated.reservedQuantity, 8);
  });

  it("reports inventory and product load failures without substituting empty data", async () => {
    await assert.rejects(
      loadInventoryPageData(
        "org-a",
        async () => {
          throw new ApiError("Forbidden", 403);
        },
        async () => [],
      ),
      /Inventory could not be loaded: Forbidden/,
    );
    await assert.rejects(
      loadInventoryPageData(
        "org-a",
        async () => [],
        async () => {
          throw new Error("products unavailable");
        },
      ),
      /Product details could not be loaded: products unavailable/,
    );
    assert.equal(isAuthorizationError(new ApiError("Forbidden", 403)), true);
    assert.equal(isAuthorizationError(new ApiError("Unavailable", 503)), false);
  });
});
