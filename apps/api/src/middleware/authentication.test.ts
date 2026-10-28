import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import type { Response } from 'express';
import { describe, it } from 'node:test';
import {
  createAuthenticate,
  type AuthenticatedRequest,
  type AuthenticationUser,
} from './authentication';

const secret = 'isolated-test-signing-secret-at-least-32';

async function authenticateRequest(
  authorization: string | undefined,
  user: AuthenticationUser | undefined
): Promise<{
  request: AuthenticatedRequest;
  status?: number;
  body?: unknown;
  nextCalls: number;
}> {
  const request = {
    headers: authorization === undefined ? {} : { authorization },
  } as AuthenticatedRequest;
  let status: number | undefined;
  let body: unknown;
  let nextCalls = 0;
  const response = {
    status(code: number) {
      status = code;
      return this;
    },
    json(value: unknown) {
      body = value;
      return this;
    },
  } as unknown as Response;
  const middleware = createAuthenticate(async () => user, secret);

  await middleware(request, response, () => {
    nextCalls += 1;
  });

  return { request, status, body, nextCalls };
}

describe('authentication account eligibility', () => {
  it('rejects authenticated sessions for disabled accounts', async () => {
    const token = jwt.sign({ sub: 'disabled-user' }, secret, { expiresIn: '5m' });
    const result = await authenticateRequest(`Bearer ${token}`, {
      id: 'disabled-user',
      email: 'disabled@example.test',
      role: 'user',
      isActive: 0,
    });

    assert.equal(result.status, 401);
    assert.equal(result.nextCalls, 0);
    assert.equal(result.request.user, undefined);
  });

  it('uses the current database role instead of the JWT role claim', async () => {
    const token = jwt.sign({ sub: 'staff-user', role: 'admin' }, secret, { expiresIn: '5m' });
    const result = await authenticateRequest(`Bearer ${token}`, {
      id: 'staff-user',
      email: 'staff@example.test',
      role: 'staff',
      isActive: 1,
    });

    assert.equal(result.nextCalls, 1);
    assert.equal(result.request.user?.role, 'staff');
  });

  it('rejects missing credentials before looking up an account', async () => {
    const result = await authenticateRequest(undefined, undefined);

    assert.equal(result.status, 401);
    assert.equal(result.nextCalls, 0);
  });
});
