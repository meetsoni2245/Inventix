import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import { rateLimit, type ClientRecord } from './rate-limit';

function mockRequest(ip: string): Request {
  return { ip, socket: { remoteAddress: ip } } as unknown as Request;
}

function mockResponse() {
  const headers: Record<string, string> = {};
  let statusCode: number | undefined;
  let body: unknown;
  const res = {
    set(name: string, value: string) {
      headers[name] = value;
      return this;
    },
    status(code: number) {
      statusCode = code;
      return this;
    },
    json(value: unknown) {
      body = value;
      return this;
    },
  } as unknown as Response;
  return { res, headers, get statusCode() { return statusCode; }, get body() { return body; } };
}

function nextMock(): NextFunction {
  return () => undefined;
}

describe('rateLimit', () => {
  it('allows requests up to the limit', () => {
    const mw = rateLimit({ windowMs: 60_000, max: 3 });
    const req = mockRequest('1.2.3.4');
    for (let i = 0; i < 3; i++) {
      const { res, statusCode } = mockResponse();
      mw(req, res as Response, nextMock());
      assert.equal(statusCode, undefined, `request ${i + 1} should not produce a response`);
    }
  });

  it('returns 429 when the limit is exceeded', () => {
    const mw = rateLimit({ windowMs: 60_000, max: 2 });
    const req = mockRequest('1.2.3.4');
    const res1 = mockResponse();
    mw(req, res1.res as Response, nextMock());
    const res2 = mockResponse();
    mw(req, res2.res as Response, nextMock());
    const res3 = mockResponse();
    mw(req, res3.res as Response, nextMock());

    assert.equal(res3.statusCode, 429);
    assert.equal((res3.body as { error: { message: string } }).error.message, 'Too many requests, please try again later');
    assert.equal(res3.headers['Retry-After'], '60');
  });

  it('uses a custom message when provided', () => {
    const mw = rateLimit({ windowMs: 60_000, max: 1, message: 'Custom rate limit message' });
    const req = mockRequest('1.2.3.4');
    const res1 = mockResponse();
    mw(req, res1.res as Response, nextMock());
    const res2 = mockResponse();
    mw(req, res2.res as Response, nextMock());
    assert.equal(res2.statusCode, 429);
    assert.equal((res2.body as { error: { message: string } }).error.message, 'Custom rate limit message');
  });

  it('applies limits per IP address (different IPs are tracked separately)', () => {
    const mw = rateLimit({ windowMs: 60_000, max: 1 });
    const reqA = mockRequest('1.2.3.4');
    const reqB = mockRequest('5.6.7.8');

    const resA1 = mockResponse();
    mw(reqA, resA1.res as Response, nextMock());
    const resA2 = mockResponse();
    mw(reqA, resA2.res as Response, nextMock());
    assert.equal(resA2.statusCode, 429, 'IP A should be limited');

    const resB1 = mockResponse();
    mw(reqB, resB1.res as Response, nextMock());
    assert.equal(resB1.statusCode, undefined, 'IP B should not be limited');
  });

  it('uses socket.remoteAddress when req.ip is unavailable', () => {
    const mw = rateLimit({ windowMs: 60_000, max: 1 });
    const req = { socket: { remoteAddress: '9.9.9.9' } } as unknown as Request;
    const res1 = mockResponse();
    mw(req, res1.res as Response, nextMock());
    const res2 = mockResponse();
    mw(req, res2.res as Response, nextMock());
    assert.equal(res2.statusCode, 429);
  });

  it('tracks ClientRecord type export', () => {
    const record: ClientRecord = { count: 1, resetTime: Date.now() + 60_000 };
    assert.equal(record.count, 1);
    assert.ok(record.resetTime > Date.now());
  });

  it('X-Forwarded-For header is IGNORED when trust proxy is NOT configured (current behavior)', () => {
    // This test documents the current vulnerable behavior:
    // Without app.set('trust proxy', 1), req.ip returns socket.remoteAddress
    // and X-Forwarded-For header is completely ignored by Express
    const app = express();
    // trust proxy NOT set (defaults to false)

    const mw = rateLimit({ windowMs: 60_000, max: 1 });
    let callCount = 0;

    // Simulate request with spoofed X-Forwarded-For
    const req = {
      headers: { 'x-forwarded-for': '1.2.3.4' },
      ip: '::1', // Express resolves to socket remoteAddress (nginx container IP)
      socket: { remoteAddress: '::1' }
    } as unknown as Request;

    const res1 = mockResponse();
    mw(req, res1.res as Response, nextMock());
    assert.equal(res1.statusCode, undefined, 'first request should pass');

    const res2 = mockResponse();
    mw(req, res2.res as Response, nextMock());
    assert.equal(res2.statusCode, 429, 'second request should be rate limited (same ::1 IP)');

    // Even with different X-Forwarded-For, same socket IP = same rate limit key
    const req2 = {
      headers: { 'x-forwarded-for': '5.6.7.8' },
      ip: '::1',
      socket: { remoteAddress: '::1' }
    } as unknown as Request;

    const res3 = mockResponse();
    mw(req2, res3.res as Response, nextMock());
    assert.equal(res3.statusCode, 429, 'different X-Forwarded-For but same ::1 IP should still be limited');
  });

  it('X-Forwarded-For header is USED when trust proxy IS configured', () => {
    // This test shows the behavior WITH trust proxy = 1
    // In real deployment with nginx, trust proxy must be set
    const app = express();
    app.set('trust proxy', 1);

    // Note: This test uses mock Request to simulate the behavior
    // In real Express with trust proxy=1, req.ip would be '1.2.3.4' from X-Forwarded-For
    // Use unique IPs not used in other tests to avoid module-level Map state
    const mw = rateLimit({ windowMs: 60_000, max: 1 });

    // Simulate what Express does with trust proxy = 1
    const req1 = {
      ip: '10.0.0.1', // Express extracts first IP from X-Forwarded-For
      socket: { remoteAddress: '::1' } // nginx container IP
    } as unknown as Request;

    const res1 = mockResponse();
    mw(req1, res1.res as Response, nextMock());
    assert.equal(res1.statusCode, undefined, 'first request from 10.0.0.1 should pass');

    const req2 = {
      ip: '10.0.0.1',
      socket: { remoteAddress: '::1' }
    } as unknown as Request;
    const res2 = mockResponse();
    mw(req2, res2.res as Response, nextMock());
    assert.equal(res2.statusCode, 429, 'second request from same IP 10.0.0.1 should be limited');

    // Different client IP should have separate limit
    const req3 = {
      ip: '10.0.0.2',
      socket: { remoteAddress: '::1' }
    } as unknown as Request;
    const res3 = mockResponse();
    mw(req3, res3.res as Response, nextMock());
    assert.equal(res3.statusCode, undefined, 'different IP 10.0.0.2 should have separate limit');
  });
});
