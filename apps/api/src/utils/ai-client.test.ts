import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { AppError } from './errors';
import { callAiService } from './ai-client';

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe('callAiService', () => {
  it('returns JSON from a successful AI response', async () => {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ productCount: 0, notes: ['empty'] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })) as typeof fetch;

    const result = await callAiService<{ productCount: number }>({
      path: '/forecast',
      body: { sales: [] },
    });

    assert.equal(result.productCount, 0);
  });

  it('maps unreachable AI service to 502', async () => {
    globalThis.fetch = (async () => {
      throw new Error('connect ECONNREFUSED');
    }) as typeof fetch;

    await assert.rejects(
      () => callAiService({ path: '/forecast', body: {} }),
      (error: unknown) => {
        assert.ok(error instanceof AppError);
        assert.equal(error.statusCode, 502);
        assert.match(error.message, /unreachable/);
        return true;
      }
    );
  });

  it('maps FastAPI 422 validation errors to 400', async () => {
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          detail: [{ loc: ['body', 'forecastHorizonDays'], msg: 'Input should be greater than or equal to 1' }],
        }),
        { status: 422, headers: { 'Content-Type': 'application/json' } }
      )) as typeof fetch;

    await assert.rejects(
      () => callAiService({ path: '/forecast', body: { forecastHorizonDays: 0 } }),
      (error: unknown) => {
        assert.ok(error instanceof AppError);
        assert.equal(error.statusCode, 400);
        assert.match(error.message, /forecastHorizonDays/);
        return true;
      }
    );
  });
});
