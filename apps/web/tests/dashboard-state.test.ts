import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  DASHBOARD_UNAVAILABLE_LABEL,
  DASHBOARD_UNAVAILABLE_VALUE,
  getVisibleDashboardState,
  isCurrentDashboardRequest,
  loadDashboardTenantData,
  type OrganizationDashboardState,
} from "../src/pages/dashboard/dashboard-state";

function dashboardState(
  organizationId: string,
  data: string | null,
  isLoading = false,
  hasLoadError = false,
): OrganizationDashboardState<string | null> {
  return { organizationId, data, isLoading, hasLoadError };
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

describe("dashboard organization data ownership", () => {
  it("loads all tenant-aware dashboard data for the selected organization", async () => {
    const calls: string[] = [];
    const data = await loadDashboardTenantData(
      "org-b",
      async (organizationId) => {
        calls.push(`products:${organizationId}`);
        return ["product"];
      },
      async (organizationId) => {
        calls.push(`inventory:${organizationId}`);
        return ["inventory"];
      },
      async (organizationId) => { calls.push(`sales:${organizationId}`); return ["sale"]; },
      async (organizationId) => { calls.push(`suppliers:${organizationId}`); return ["supplier"]; },
      async (organizationId) => { calls.push(`purchase-orders:${organizationId}`); return ["order"]; },
      async (organizationId) => { calls.push(`returns:${organizationId}`); return ["return"]; },
      async (organizationId) => { calls.push(`stock-events:${organizationId}`); return ["event"]; },
    );

    assert.deepEqual(calls, [
      "products:org-b", "inventory:org-b", "sales:org-b", "suppliers:org-b",
      "purchase-orders:org-b", "returns:org-b", "stock-events:org-b",
    ]);
    assert.deepEqual(data.products, { status: "fulfilled", value: ["product"] });
    assert.deepEqual(data.inventory, { status: "fulfilled", value: ["inventory"] });
    assert.deepEqual(data.sales, { status: "fulfilled", value: ["sale"] });
    assert.deepEqual(data.suppliers, { status: "fulfilled", value: ["supplier"] });
    assert.deepEqual(data.purchaseOrders, { status: "fulfilled", value: ["order"] });
    assert.deepEqual(data.returns, { status: "fulfilled", value: ["return"] });
    assert.deepEqual(data.stockEvents, { status: "fulfilled", value: ["event"] });
  });

  it("uses explicit unavailable placeholders instead of fabricated metrics", () => {
    assert.equal(DASHBOARD_UNAVAILABLE_VALUE, "—");
    assert.equal(DASHBOARD_UNAVAILABLE_LABEL, "Not yet enabled");
  });

  it("hides Organization A data immediately after switching to Organization B", () => {
    const state = dashboardState("org-a", "A inventory");

    assert.equal(
      getVisibleDashboardState(state, "ready", "org-b"),
      null,
    );
    assert.equal(
      getVisibleDashboardState(
        dashboardState("org-b", null, true),
        "ready",
        "org-b",
      )?.isLoading,
      true,
    );
  });

  it("does not commit a delayed Organization A response after switching to B", async () => {
    let currentRequestId = 1;
    let state: OrganizationDashboardState<string | null> | null = dashboardState(
      "org-a",
      null,
      true,
    );
    const delayedResponse = deferred<string>();
    const response = delayedResponse.promise.then((value) => {
      if (isCurrentDashboardRequest(1, currentRequestId)) {
        state = dashboardState("org-a", value);
      }
    });

    currentRequestId = 2;
    state = dashboardState("org-b", null, true);
    delayedResponse.resolve("A inventory");
    await response;

    assert.equal(state?.organizationId, "org-b");
    assert.equal(getVisibleDashboardState(state, "ready", "org-b")?.data, null);
  });

  it("rejects an old A response during rapid A-to-B-to-A switching", async () => {
    let currentRequestId = 1;
    let state: OrganizationDashboardState<string | null> | null = dashboardState(
      "org-a",
      "A initial",
    );
    const firstAResponse = deferred<string>();
    const latestAResponse = deferred<string>();
    const firstACommit = firstAResponse.promise.then((value) => {
      if (isCurrentDashboardRequest(1, currentRequestId)) {
        state = dashboardState("org-a", value);
      }
    });

    currentRequestId = 2;
    state = dashboardState("org-b", null, true);
    currentRequestId = 3;
    state = dashboardState("org-a", null, true);
    const latestACommit = latestAResponse.promise.then((value) => {
      if (isCurrentDashboardRequest(3, currentRequestId)) {
        state = dashboardState("org-a", value);
      }
    });

    firstAResponse.resolve("A stale");
    await firstACommit;
    assert.equal(state?.data, null);

    latestAResponse.resolve("A current");
    await latestACommit;
    assert.equal(getVisibleDashboardState(state, "ready", "org-a")?.data, "A current");
  });

  it("hides data when organization context is missing or no longer valid", () => {
    const state = dashboardState("org-a", "A inventory");

    assert.equal(getVisibleDashboardState(state, "loading", "org-a"), null);
    assert.equal(getVisibleDashboardState(state, "selection-required", null), null);
    assert.equal(getVisibleDashboardState(state, "unauthorized", "org-a"), null);
    assert.equal(getVisibleDashboardState(state, "unauthenticated", "org-a"), null);
    assert.equal(getVisibleDashboardState(state, "none", null), null);
  });

  it("keeps failed data unavailable and displays data after a successful recovery", async () => {
    let currentRequestId = 1;
    let state: OrganizationDashboardState<string | null> | null = dashboardState(
      "org-a",
      null,
      true,
    );
    const failedResponse = deferred<string>();
    const failureCommit = failedResponse.promise.then(
      (value) => {
        if (isCurrentDashboardRequest(1, currentRequestId)) {
          state = dashboardState("org-a", value);
        }
      },
      () => {
        if (isCurrentDashboardRequest(1, currentRequestId)) {
          state = dashboardState("org-a", null, false, true);
        }
      },
    );

    failedResponse.reject(new Error("request failed"));
    await failureCommit;
    assert.equal(
      getVisibleDashboardState(state, "ready", "org-a")?.hasLoadError,
      true,
    );
    assert.equal(getVisibleDashboardState(state, "ready", "org-a")?.data, null);

    currentRequestId = 2;
    state = dashboardState("org-a", null, true);
    const recoveredResponse = deferred<string>();
    const recoveryCommit = recoveredResponse.promise.then((value) => {
      if (isCurrentDashboardRequest(2, currentRequestId)) {
        state = dashboardState("org-a", value);
      }
    });
    recoveredResponse.resolve("A recovered inventory");
    await recoveryCommit;

    assert.equal(
      getVisibleDashboardState(state, "ready", "org-a")?.data,
      "A recovered inventory",
    );
    assert.equal(
      getVisibleDashboardState(state, "ready", "org-a")?.hasLoadError,
      false,
    );
  });
});
