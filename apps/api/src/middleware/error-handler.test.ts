import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ZodError, z } from 'zod';
import { errorHandler } from './error-handler';
import { AppError, ConflictError, NotFoundError } from '../utils/errors';

function mockResponse() {
  const captured: { statusCode?: number; body?: unknown } = {};
  const res = {
    status(code: number) {
      captured.statusCode = code;
      return res;
    },
    json(value: unknown) {
      captured.body = value;
      return res;
    },
  };
  return { res, captured };
}

describe('errorHandler', () => {
  it('returns AppError status code and message without a stack trace', () => {
    const { res, captured } = mockResponse();
    const error = new ConflictError("Product with SKU 'EXISTING' already exists");

    errorHandler(error, {} as never, res as never, () => {});

    assert.equal(captured.statusCode, 409);
    assert.equal((captured.body as { error: { message: string } }).error.message, "Product with SKU 'EXISTING' already exists");
    assert.equal((captured.body as { error: { message: string } }).error.stack, undefined);
  });

  it('returns 500 with a generic message for a plain Error', () => {
    const { res, captured } = mockResponse();
    const error = new Error('Organization context is required');

    errorHandler(error, {} as never, res as never, () => {});

    assert.equal(captured.statusCode, 500);
    assert.equal((captured.body as { error: { message: string } }).error.message, 'Internal server error');
    assert.equal((captured.body as { error: { message: string } }).error.stack, undefined);
  });

  it('does not leak raw messages or stack traces for unexpected errors', () => {
    const { res, captured } = mockResponse();
    const error = new Error('Unexpected internal failure at /secrets/config');

    errorHandler(error, {} as never, res as never, () => {});

    assert.equal(captured.statusCode, 500);
    assert.notEqual(
      (captured.body as { error: { message: string } }).error.message,
      'Unexpected internal failure at /secrets/config'
    );
    assert.equal((captured.body as { error: { message: string } }).error.message, 'Internal server error');
    assert.equal((captured.body as { error: { message: string } }).error.stack, undefined);
  });

  it('returns 400 for ZodError with a safe message', () => {
    const { res, captured } = mockResponse();
    const schema = z.object({ quantity: z.number().min(1) });
    const error = new ZodError([
      {
        code: 'too_small',
        minimum: 1,
        type: 'number',
        inclusive: true,
        exact: false,
        message: 'Number must be greater than or equal to 1',
        path: ['quantity'],
      },
    ]);

    errorHandler(error, {} as never, res as never, () => {});

    assert.equal(captured.statusCode, 400);
    assert.equal((captured.body as { error: { message: string } }).error.message, 'Validation failed');
    assert.ok(Array.isArray((captured.body as { error: { issues: unknown } }).error.issues));
  });

  it('preserves NotFoundError status code and safe message', () => {
    const { res, captured } = mockResponse();
    const error = new NotFoundError("Sale with ID 'abc' not found");

    errorHandler(error, {} as never, res as never, () => {});

    assert.equal(captured.statusCode, 404);
    assert.equal((captured.body as { error: { message: string } }).error.message, "Sale with ID 'abc' not found");
    assert.equal((captured.body as { error: { message: string } }).error.stack, undefined);
  });

  it('treats an AppError with a custom status code', () => {
    const { res, captured } = mockResponse();
    const error = new AppError('Authentication required', 401);

    errorHandler(error, {} as never, res as never, () => {});

    assert.equal(captured.statusCode, 401);
    assert.equal((captured.body as { error: { message: string } }).error.message, 'Authentication required');
  });
});
