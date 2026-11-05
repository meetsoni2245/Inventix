import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Request, Response } from 'express';
import { AiUsageGuard, AiUsageLimitError } from './usage-guard';

function request(userId: string, organizationId: string): Request {
  return {
    user: { id: userId, email: `${userId}@example.test`, role: 'user' },
    organization: { userId, organizationId, role: 'Owner' },
  } as unknown as Request;
}

function response(): { response: Response; statusCode: () => number | undefined } {
  let code: number | undefined;
  const value = {
    set() {
      return value;
    },
    status(nextCode: number) {
      code = nextCode;
      return value;
    },
    json() {
      return value;
    },
  } as unknown as Response;
  return { response: value, statusCode: () => code };
}

function guard(
  overrides: Partial<ConstructorParameters<typeof AiUsageGuard>[0]> = {}
): AiUsageGuard {
  return new AiUsageGuard({
    windowMs: 60_000,
    userRequestsPerWindow: 2,
    organizationRequestsPerWindow: 3,
    organizationConcurrentRequests: 2,
    ...overrides,
  });
}

function apply(
  usageGuard: AiUsageGuard,
  userId: string,
  organizationId: string
): number | undefined {
  const res = response();
  usageGuard.middleware()(request(userId, organizationId), res.response, () => undefined);
  return res.statusCode();
}

describe('AiUsageGuard', () => {
  it('isolates request budgets by verified organization and authenticated user', () => {
    const usageGuard = guard();
    assert.equal(apply(usageGuard, 'user-a', 'org-a'), undefined);
    assert.equal(apply(usageGuard, 'user-a', 'org-a'), undefined);
    assert.equal(apply(usageGuard, 'user-a', 'org-a'), 429);
    assert.equal(apply(usageGuard, 'user-b', 'org-a'), undefined);
    assert.equal(apply(usageGuard, 'user-a', 'org-b'), undefined);
  });

  it('enforces the aggregate organization budget across users', () => {
    const usageGuard = guard({ userRequestsPerWindow: 5, organizationRequestsPerWindow: 2 });
    assert.equal(apply(usageGuard, 'user-a', 'org-a'), undefined);
    assert.equal(apply(usageGuard, 'user-b', 'org-a'), undefined);
    assert.equal(apply(usageGuard, 'user-c', 'org-a'), 429);
    assert.equal(apply(usageGuard, 'user-c', 'org-b'), undefined);
  });

  it('caps parallel organization work atomically and releases slots after completion', async () => {
    const usageGuard = guard({ organizationConcurrentRequests: 1 });
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    const first = usageGuard.withOrganizationSlot('org-a', async () => pending);
    await assert.rejects(
      () => usageGuard.withOrganizationSlot('org-a', async () => undefined),
      AiUsageLimitError
    );
    assert.equal(usageGuard.activeSlots('org-a'), 1);
    release();
    await first;
    assert.equal(usageGuard.activeSlots('org-a'), 0);
    await usageGuard.withOrganizationSlot('org-a', async () => undefined);
  });

  it('releases a slot when upstream work throws', async () => {
    const usageGuard = guard({ organizationConcurrentRequests: 1 });
    await assert.rejects(
      () =>
        usageGuard.withOrganizationSlot('org-a', async () => {
          throw new Error('upstream failure');
        }),
      /upstream failure/
    );
    assert.equal(usageGuard.activeSlots('org-a'), 0);
  });
});
