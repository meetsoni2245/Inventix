import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import type { OrganizationMembership } from "../src/types";
import {
  canLoadTenantDashboard,
  getOrganizationContextMessage,
  resolveOrganizationSelection,
} from "../src/features/organization/selection";
import { ApiError, apiFetch, tenantApiFetch } from "../src/lib/api";

const memberships: OrganizationMembership[] = [
  {
    organizationId: "org-a",
    organizationName: "Organization A",
    role: "Owner",
    status: "active",
  },
  {
    organizationId: "org-b",
    organizationName: "Organization B",
    role: "Manager",
    status: "active",
  },
];

const originalFetch = globalThis.fetch;
const originalStorageDescriptor = Object.getOwnPropertyDescriptor(
  globalThis,
  "localStorage",
);

afterEach(() => {
  globalThis.fetch = originalFetch;
  if (originalStorageDescriptor) {
    Object.defineProperty(
      globalThis,
      "localStorage",
      originalStorageDescriptor,
    );
  } else {
    Reflect.deleteProperty(globalThis, "localStorage");
  }
});

function installApiMocks(
  capture: (url: RequestInfo | URL, init?: RequestInit) => void,
): void {
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key: string) =>
        key === "inventix_token" ? "test-token" : null,
    },
  });
  globalThis.fetch = async (url, init) => {
    capture(url, init);
    return new Response("[]", {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };
}

describe("organization selection", () => {
  it("requires an explicit choice when multiple memberships exist", () => {
    assert.deepEqual(resolveOrganizationSelection(memberships), {
      selectedOrganizationId: null,
      status: "selection-required",
    });
  });

  it("supports switching only between returned active memberships", () => {
    assert.deepEqual(resolveOrganizationSelection(memberships, "org-a"), {
      selectedOrganizationId: "org-a",
      status: "ready",
    });
    assert.deepEqual(resolveOrganizationSelection(memberships, "org-b"), {
      selectedOrganizationId: "org-b",
      status: "ready",
    });
  });

  it("handles no memberships and a single unambiguous membership", () => {
    assert.deepEqual(resolveOrganizationSelection([]), {
      selectedOrganizationId: null,
      status: "none",
    });
    assert.deepEqual(resolveOrganizationSelection([memberships[0]]), {
      selectedOrganizationId: "org-a",
      status: "ready",
    });
  });

  it("clears stale selections rather than trusting identifiers absent from refreshed membership", () => {
    assert.deepEqual(
      resolveOrganizationSelection([memberships[1]], "revoked-org"),
      {
        selectedOrganizationId: "org-b",
        status: "ready",
      },
    );
    assert.deepEqual(resolveOrganizationSelection(memberships, "revoked-org"), {
      selectedOrganizationId: null,
      status: "selection-required",
    });
  });

  it("only enables tenant dashboard loading with a verified selected organization", () => {
    assert.equal(canLoadTenantDashboard("loading", null), false);
    assert.equal(canLoadTenantDashboard("none", null), false);
    assert.equal(canLoadTenantDashboard("selection-required", null), false);
    assert.equal(canLoadTenantDashboard("error", null), false);
    assert.equal(canLoadTenantDashboard("unauthorized", null), false);
    assert.equal(canLoadTenantDashboard("ready", "org-a"), true);
    assert.equal(canLoadTenantDashboard("ready", "   "), false);
    assert.equal(
      getOrganizationContextMessage("none"),
      "No active organization membership is available.",
    );
    assert.equal(
      getOrganizationContextMessage("unauthorized"),
      "Your session is no longer authorized. Sign in again to continue.",
    );
    assert.equal(getOrganizationContextMessage("ready"), null);
  });
});

describe("tenant API request context", () => {
  it("attaches the selected organization and auth token to tenant calls", async () => {
    let requestHeaders = new Headers();
    installApiMocks((_url, init) => {
      requestHeaders = new Headers(init?.headers);
    });

    await tenantApiFetch("/api/inventory", "org-b", {
      headers: { "x-organization-id": "forged-org" },
    });

    assert.equal(requestHeaders.get("x-organization-id"), "org-b");
    assert.equal(requestHeaders.get("Authorization"), "Bearer test-token");
  });

  it("does not attach organization context to non-tenant calls", async () => {
    let requestHeaders = new Headers();
    installApiMocks((_url, init) => {
      requestHeaders = new Headers(init?.headers);
    });

    await apiFetch("/api/organizations", {
      headers: { "x-organization-id": "untrusted-org" },
    });

    assert.equal(requestHeaders.has("x-organization-id"), false);
    assert.equal(requestHeaders.get("Authorization"), "Bearer test-token");
  });

  it("rejects missing organization context before making a tenant request", async () => {
    let requestCount = 0;
    installApiMocks(() => {
      requestCount += 1;
    });

    await assert.rejects(
      tenantApiFetch("/api/inventory", "  "),
      (error: unknown) =>
        error instanceof ApiError &&
        error.status === 400 &&
        error.message ===
          "Select an organization before requesting tenant data",
    );
    assert.equal(requestCount, 0);
  });
});
