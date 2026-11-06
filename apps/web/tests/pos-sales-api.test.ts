import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { checkout } from "../src/services/api/sales";
import type { CheckoutSaleInput } from "../src/types";

const originalFetch = globalThis.fetch;
const originalStorageDescriptor = Object.getOwnPropertyDescriptor(
  globalThis,
  "localStorage"
);

afterEach(() => {
  globalThis.fetch = originalFetch;
  if (originalStorageDescriptor) {
    Object.defineProperty(globalThis, "localStorage", originalStorageDescriptor);
  } else {
    Reflect.deleteProperty(globalThis, "localStorage");
  }
});

function installStorageMock(): void {
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: () => "mock-token",
      setItem: () => {},
      removeItem: () => {},
      clear: () => {},
      key: () => null,
      length: 0,
    },
  });
}

describe("POS Sales API client", () => {
  it("sends exactly one batch checkout request with items array and tenant organization header", async () => {
    installStorageMock();
    const calls: Array<{ url: string; options: RequestInit }> = [];

    const mockResponse = {
      transaction: {
        id: "tx-test-123",
        organizationId: "org-pos-test",
        totalPriceInCents: 5000,
        soldAt: "2026-11-02T10:00:00Z",
        createdAt: "2026-11-02T10:00:00Z",
      },
      items: [
        {
          id: "item-1",
          transactionId: "tx-test-123",
          productId: "prod-1",
          quantity: 2,
          unitPriceInCents: 1500,
          totalPriceInCents: 3000,
        },
        {
          id: "item-2",
          transactionId: "tx-test-123",
          productId: "prod-2",
          quantity: 1,
          unitPriceInCents: 2000,
          totalPriceInCents: 2000,
        },
      ],
    };

    globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), options: init ?? {} });
      return new Response(JSON.stringify(mockResponse), {
        status: 201,
        headers: { "Content-Type": "application/json" },
      });
    };

    const payload: CheckoutSaleInput = {
      items: [
        { productId: "prod-1", quantity: 2 },
        { productId: "prod-2", quantity: 1 },
      ],
    };

    const result = await checkout("org-pos-test", payload);

    assert.equal(calls.length, 1, "Must make exactly one network call for checkout");
    assert.equal(calls[0].url, "/api/sales/checkout");
    assert.equal(calls[0].options.method, "POST");

    const headers = new Headers(calls[0].options.headers);
    assert.equal(headers.get("x-organization-id"), "org-pos-test");
    assert.equal(headers.get("Authorization"), "Bearer mock-token");

    const body = JSON.parse(String(calls[0].options.body));
    assert.deepEqual(body, payload);

    assert.equal(result.transaction.id, "tx-test-123");
    assert.equal(result.items.length, 2);
    assert.equal(result.transaction.totalPriceInCents, 5000);
  });
});
