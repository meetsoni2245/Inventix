import assert from 'node:assert/strict';
import { after, afterEach, before, describe, it } from 'node:test';
import jwt from 'jsonwebtoken';

const SERVICE_SECRET = 'isolated-test-ai-service-secret-at-least-32-bytes';
const USER_SECRET = 'isolated-test-user-jwt-secret-at-least-32-bytes';
const originalFetch = globalThis.fetch;
let AppError: typeof import('./errors').AppError;
let callAiService: typeof import('./ai-client').callAiService;

before(async () => {
  process.env.NODE_ENV = 'test';
  process.env.JWT_SECRET = USER_SECRET;
  process.env.AI_SERVICE_JWT_SECRET = SERVICE_SECRET;
  ({ AppError } = await import('./errors'));
  ({ callAiService } = await import('./ai-client'));
});

after(() => {
  delete process.env.AI_SERVICE_JWT_SECRET;
  delete process.env.JWT_SECRET;
});

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe('callAiService', () => {
  it('sends a dedicated service JWT and verified organization header', async () => {
    let captured: RequestInit | undefined;
    globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      captured = init;
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as typeof fetch;

    await callAiService({ path: '/forecast', body: {}, organizationId: 'org-a' });
    const headers = new Headers(captured?.headers);
    assert.equal(headers.get('X-Organization-ID'), 'org-a');
    const serviceToken = headers.get('Authorization')?.replace(/^Bearer /, '');
    assert.ok(serviceToken);
    const claims = jwt.verify(serviceToken, SERVICE_SECRET, {
      algorithms: ['HS256'], issuer: 'inventix-api', audience: 'inventix-ai-service',
    }) as jwt.JwtPayload;
    assert.equal(claims.sub, 'inventix-api');
    assert.equal(claims.iss, 'inventix-api');
    assert.equal(claims.aud, 'inventix-ai-service');
    assert.equal(claims.organization_id, 'org-a');
    assert.equal((claims.exp ?? 0) - (claims.iat ?? 0), 60);
    assert.notEqual(serviceToken, jwt.sign({ sub: 'user-a' }, USER_SECRET));
  });

  it('always signs with the active key and never uses a configured previous key', async () => {
    process.env.AI_SERVICE_JWT_PREVIOUS_SECRET = 'previous-ai-service-key-that-is-at-least-32-bytes';
    globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      const token = new Headers(init?.headers).get('Authorization')?.replace(/^Bearer /, '');
      assert.ok(token);
      assert.doesNotThrow(() =>
        jwt.verify(token, SERVICE_SECRET, {
          algorithms: ['HS256'],
          issuer: 'inventix-api',
          audience: 'inventix-ai-service',
        })
      );
      assert.throws(() =>
        jwt.verify(token, process.env.AI_SERVICE_JWT_PREVIOUS_SECRET!, {
          algorithms: ['HS256'],
          issuer: 'inventix-api',
          audience: 'inventix-ai-service',
        })
      );
      return new Response('{}', { status: 200 });
    }) as typeof fetch;

    await callAiService({ path: '/forecast', body: {}, organizationId: 'org-a' });
    delete process.env.AI_SERVICE_JWT_PREVIOUS_SECRET;
  });

  it('returns JSON from a successful AI response', async () => {
    globalThis.fetch = (async () => new Response(JSON.stringify({ productCount: 0 }), { status: 200 })) as typeof fetch;
    const result = await callAiService<{ productCount: number }>({
      path: '/forecast', body: { sales: [] }, organizationId: 'org-a',
    });
    assert.equal(result.productCount, 0);
  });

  it('fails safely when service credentials are missing', async () => {
    process.env.AI_SERVICE_JWT_SECRET = '';
    let fetchCalls = 0;
    globalThis.fetch = (async () => { fetchCalls++; return new Response('{}'); }) as typeof fetch;
    await assert.rejects(() => callAiService({ path: '/forecast', body: {}, organizationId: 'org-a' }),
      (error: unknown) => error instanceof AppError && error.statusCode === 503);
    assert.equal(fetchCalls, 0);
    process.env.AI_SERVICE_JWT_SECRET = SERVICE_SECRET;
  });

  it('maps unreachable AI service to 502', async () => {
    globalThis.fetch = (async () => { throw new Error('connect ECONNREFUSED'); }) as typeof fetch;
    await assert.rejects(() => callAiService({ path: '/forecast', body: {}, organizationId: 'org-a' }),
      (error: unknown) => error instanceof AppError && error.statusCode === 502 && error.message === 'AI service is unavailable');
  });

  it('aborts the underlying request and maps timeout to 504', async () => {
    let aborted = false;
    globalThis.fetch = ((_: string | URL | Request, init?: RequestInit) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => {
        aborted = true;
        const error = new Error('aborted'); error.name = 'AbortError'; reject(error);
      });
    })) as typeof fetch;
    await assert.rejects(() => callAiService({ path: '/forecast', body: {}, organizationId: 'org-a', timeoutMs: 5 }),
      (error: unknown) => error instanceof AppError && error.statusCode === 504);
    assert.equal(aborted, true);
  });

  it('maps FastAPI 422 validation errors to 400', async () => {
    globalThis.fetch = (async () => new Response(JSON.stringify({ detail: [{ loc: ['body', 'horizon'], msg: 'invalid' }] }), { status: 422 })) as typeof fetch;
    await assert.rejects(() => callAiService({ path: '/forecast', body: {}, organizationId: 'org-a' }),
      (error: unknown) => error instanceof AppError && error.statusCode === 400 && error.message.includes('horizon'));
  });
});
