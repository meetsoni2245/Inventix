import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ApiError } from "../src/lib/api";
import {
  canManageSuppliers,
  filterSuppliers,
  getVisibleSuppliersState,
  isAuthorizationError,
  isCurrentSuppliersRequest,
  loadSuppliersPageData,
  mutateSupplierAndReload,
  validateSupplierForm,
  type OrganizationSuppliersState,
} from "../src/pages/suppliers/suppliers-page-state";
import type { Supplier } from "../src/types";

function supplier(id: string, values: Partial<Supplier> = {}): Supplier {
  return {
    id,
    organizationId: "org-a",
    name: `Supplier ${id}`,
    email: null,
    phone: null,
    address: null,
    createdAt: "",
    updatedAt: "",
    ...values,
  };
}

function state(
  organizationId: string,
  records: Supplier[],
): OrganizationSuppliersState {
  return {
    organizationId,
    suppliers: records,
    isLoading: false,
    error: null,
    authorizationError: false,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

describe("suppliers page organization and mutation state", () => {
  it("filters suppliers by name, email, phone, or address", () => {
    const acme = supplier("acme", { name: "Acme Foods", email: "sales@acme.test", phone: "555-0101", address: "Market Street" });
    const other = supplier("other", { name: "Other Supply", email: "hello@other.test", phone: "555-0202", address: "Oak Avenue" });

    assert.deepEqual(filterSuppliers([acme, other], "  ACME "), [acme]);
    assert.deepEqual(filterSuppliers([acme, other], "hello@other.test"), [other]);
    assert.deepEqual(filterSuppliers([acme, other], "555-0101"), [acme]);
    assert.deepEqual(filterSuppliers([acme, other], "oak avenue"), [other]);
    assert.deepEqual(filterSuppliers([acme, other], "missing"), []);
  });

  it("loads suppliers using only the supplied organization ID", async () => {
    const calls: string[] = [];
    const loaded = await loadSuppliersPageData("org-b", async (organizationId) => {
      calls.push(organizationId);
      return [supplier("b", { organizationId })];
    });

    assert.deepEqual(calls, ["org-b"]);
    assert.equal(loaded[0].organizationId, "org-b");
  });

  it("hides prior organization data when selection or verified context changes", () => {
    const orgA = state("org-a", [supplier("a")]);

    assert.equal(getVisibleSuppliersState(orgA, "ready", "org-b"), null);
    assert.equal(getVisibleSuppliersState(orgA, "loading", "org-a"), null);
    assert.equal(getVisibleSuppliersState(orgA, "unauthorized", "org-a"), null);
    assert.equal(getVisibleSuppliersState(orgA, "ready", null), null);
    assert.equal(getVisibleSuppliersState(orgA, "ready", "org-a")?.suppliers[0].id, "a");
  });

  it("ignores delayed responses from prior selections, including A-to-B-to-A", async () => {
    let requestId = 1;
    let currentState: OrganizationSuppliersState | null = state("org-a", []);
    const firstA = deferred<Supplier[]>();
    const latestA = deferred<Supplier[]>();
    const commit = (
      responseId: number,
      organizationId: string,
      response: Promise<Supplier[]>,
    ) =>
      response.then((records) => {
        if (isCurrentSuppliersRequest(responseId, requestId)) {
          currentState = state(organizationId, records);
        }
      });

    const staleResponse = commit(1, "org-a", firstA.promise);
    requestId = 2;
    currentState = state("org-b", []);
    requestId = 3;
    currentState = state("org-a", []);
    const currentResponse = commit(3, "org-a", latestA.promise);

    firstA.resolve([supplier("stale")]);
    await staleResponse;
    assert.deepEqual(currentState?.suppliers, []);

    latestA.resolve([supplier("current")]);
    await currentResponse;
    assert.deepEqual(currentState?.suppliers.map(({ id }) => id), ["current"]);
  });

  it("validates a nonblank name and optional email, trimming submitted fields", () => {
    assert.equal(
      validateSupplierForm({
        name: " ",
        email: "not-an-email",
        phone: "",
        address: "",
      }).input,
      null,
    );
    assert.deepEqual(
      validateSupplierForm({
        name: "  Acme  ",
        email: " contact@acme.test ",
        phone: " 123 ",
        address: " Main Street ",
      }),
      {
        input: {
          name: "Acme",
          email: "contact@acme.test",
          phone: "123",
          address: "Main Street",
        },
        errors: null,
      },
    );
  });

  it("limits mutation controls to Owner and Manager roles", () => {
    assert.equal(canManageSuppliers("Owner"), true);
    assert.equal(canManageSuppliers("Manager"), true);
    assert.equal(canManageSuppliers("Staff"), false);
  });

  it("does not repeat a successful mutation if its subsequent refresh fails", async () => {
    let mutationCount = 0;
    let refreshCount = 0;
    const result = await mutateSupplierAndReload(
      "org-a",
      async () => {
        mutationCount += 1;
        return supplier("created");
      },
      async (organizationId) => {
        assert.equal(organizationId, "org-a");
        refreshCount += 1;
        throw new Error("temporary list failure");
      },
    );

    assert.equal(result.result.id, "created");
    assert.equal(result.refreshedSuppliers, null);
    assert.match(String(result.refreshError), /temporary list failure/);
    assert.equal(mutationCount, 1);
    assert.equal(refreshCount, 1);
  });

  it("can recover from a failed list request and classifies authorization failures", async () => {
    await assert.rejects(
      loadSuppliersPageData("org-a", async () => {
        throw new ApiError("Forbidden", 403);
      }),
      /Forbidden/,
    );
    const recovered = await loadSuppliersPageData("org-a", async () => [supplier("recovered")]);
    assert.equal(recovered[0].id, "recovered");
    assert.equal(isAuthorizationError(new ApiError("Forbidden", 403)), true);
    assert.equal(isAuthorizationError(new ApiError("Unavailable", 503)), false);
  });
});
