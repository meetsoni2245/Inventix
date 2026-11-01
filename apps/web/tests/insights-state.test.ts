import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  getVisibleOrganizationProductsState,
  isCurrentInsightsRequest,
  requestOrganizationProducts,
  type OrganizationProductsState,
} from "../src/pages/insights/insights-state";

type TestProduct = { id: string; name: string };

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

describe("Insights organization-scoped product loading", () => {
  it("does not fetch products before organization context is ready", () => {
    let requestCount = 0;
    const getProducts = async (): Promise<TestProduct[]> => {
      requestCount += 1;
      return [];
    };

    assert.equal(requestOrganizationProducts("loading", null, getProducts), null);
    assert.equal(
      requestOrganizationProducts("selection-required", null, getProducts),
      null,
    );
    assert.equal(
      requestOrganizationProducts("unauthorized", "org-a", getProducts),
      null,
    );
    assert.equal(requestCount, 0);
  });

  it("fetches with the verified selected organization ID", async () => {
    const calls: string[] = [];
    const request = requestOrganizationProducts(
      "ready",
      "org-b",
      async (organizationId) => {
        calls.push(organizationId);
        return [{ id: "product-b", name: "Product B" }];
      },
    );

    assert.ok(request);
    assert.deepEqual(await request, [{ id: "product-b", name: "Product B" }]);
    assert.deepEqual(calls, ["org-b"]);
  });

  it("hides old products immediately and ignores a delayed response after switching organizations", async () => {
    let currentRequestId = 1;
    let state: OrganizationProductsState<TestProduct> | null = {
      organizationId: "org-a",
      products: [{ id: "product-a", name: "Product A" }],
      isLoading: false,
      error: null,
    };
    const delayedProducts = deferred<TestProduct[]>();
    const request = requestOrganizationProducts(
      "ready",
      "org-a",
      () => delayedProducts.promise,
    );
    assert.ok(request);
    const response = request.then((products) => {
      if (isCurrentInsightsRequest(1, currentRequestId)) {
        state = {
          organizationId: "org-a",
          products,
          isLoading: false,
          error: null,
        };
      }
    });

    currentRequestId = 2;
    state = {
      organizationId: "org-b",
      products: [],
      isLoading: true,
      error: null,
    };
    assert.equal(
      getVisibleOrganizationProductsState(state, "ready", "org-b")?.products.length,
      0,
    );
    delayedProducts.resolve([{ id: "late-a", name: "Late A" }]);
    await response;

    assert.equal(state?.organizationId, "org-b");
    assert.equal(
      getVisibleOrganizationProductsState(state, "ready", "org-b")?.products.length,
      0,
    );
  });

  it("hides products whenever organization context is invalid", () => {
    const state: OrganizationProductsState<TestProduct> = {
      organizationId: "org-a",
      products: [{ id: "product-a", name: "Product A" }],
      isLoading: false,
      error: null,
    };

    assert.equal(getVisibleOrganizationProductsState(state, "loading", "org-a"), null);
    assert.equal(getVisibleOrganizationProductsState(state, "none", null), null);
    assert.equal(
      getVisibleOrganizationProductsState(state, "selection-required", null),
      null,
    );
    assert.equal(getVisibleOrganizationProductsState(state, "unauthenticated", null), null);
  });

  it("reports product failures and allows a later successful retry", async () => {
    const failedRequest = requestOrganizationProducts(
      "ready",
      "org-a",
      async () => {
        throw new Error("temporary failure");
      },
    );
    assert.ok(failedRequest);
    await assert.rejects(failedRequest, /temporary failure/);

    const retry = requestOrganizationProducts(
      "ready",
      "org-a",
      async () => [{ id: "product-a", name: "Recovered product" }],
    );
    assert.ok(retry);
    assert.deepEqual(await retry, [{ id: "product-a", name: "Recovered product" }]);
  });
});
