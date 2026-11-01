import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import {
  createSupplier,
  deleteSupplier,
  getSupplierById,
  getSuppliers,
  updateSupplier,
} from "../src/services/api/suppliers";
import type { Supplier } from "../src/types";

const originalFetch = globalThis.fetch;
const originalStorageDescriptor = Object.getOwnPropertyDescriptor(
  globalThis,
  "localStorage",
);

afterEach(() => {
  globalThis.fetch = originalFetch;
  if (originalStorageDescriptor) {
    Object.defineProperty(globalThis, "localStorage", originalStorageDescriptor);
  } else {
    Reflect.deleteProperty(globalThis, "localStorage");
  }
});

function supplier(): Supplier {
  return {
    id: "supplier-a",
    organizationId: "org-a",
    name: "Supplier A",
    email: null,
    phone: null,
    address: null,
    createdAt: "",
    updatedAt: "",
  };
}

describe("tenant supplier API client", () => {
  it("uses the verified organization context for every supplier operation", async () => {
    const calls: Array<{
      url: string;
      method: string;
      organizationId: string | null;
      body: string | null;
    }> = [];
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: {
        getItem: (key: string) => (key === "inventix_token" ? "test-token" : null),
      },
    });
    globalThis.fetch = async (url, init) => {
      const headers = new Headers(init?.headers);
      calls.push({
        url: String(url),
        method: init?.method ?? "GET",
        organizationId: headers.get("x-organization-id"),
        body: typeof init?.body === "string" ? init.body : null,
      });
      return new Response(
        String(url) === "/api/suppliers" && (init?.method ?? "GET") === "GET"
          ? "[]"
          : JSON.stringify(supplier()),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    };

    await getSuppliers("org-a");
    await getSupplierById("org-a", "supplier/a");
    await createSupplier("org-a", { name: "New supplier" });
    await updateSupplier("org-a", "supplier-a", { name: "Updated supplier" });
    await deleteSupplier("org-a", "supplier-a");

    assert.deepEqual(
      calls.map(({ url, method, organizationId }) => ({ url, method, organizationId })),
      [
        { url: "/api/suppliers", method: "GET", organizationId: "org-a" },
        {
          url: "/api/suppliers/supplier%2Fa",
          method: "GET",
          organizationId: "org-a",
        },
        { url: "/api/suppliers", method: "POST", organizationId: "org-a" },
        {
          url: "/api/suppliers/supplier-a",
          method: "PATCH",
          organizationId: "org-a",
        },
        {
          url: "/api/suppliers/supplier-a",
          method: "DELETE",
          organizationId: "org-a",
        },
      ],
    );
    assert.equal(calls[2].body, JSON.stringify({ name: "New supplier" }));
    assert.equal(calls[3].body, JSON.stringify({ name: "Updated supplier" }));
  });
});
