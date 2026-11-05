import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import jwt from 'jsonwebtoken';
import { verifyTokenSubject } from './token';

describe('verified JWT identity', () => {
  const secret = 'test-secret-that-is-at-least-32-characters-long';

  it('extracts only the subject, ignoring role and email claims', () => {
    const token = jwt.sign({ sub: 'user-1', role: 'admin', email: 'forged@example.test' }, secret, {
      expiresIn: '1h',
    });
    assert.equal(verifyTokenSubject(token, secret), 'user-1');
  });

  it('rejects invalid signatures, missing subjects, and expired tokens', () => {
    const invalidSignature = jwt.sign({ sub: 'user-1' }, 'a-different-test-secret');
    const noSubject = jwt.sign({ role: 'admin' }, secret);
    const expired = jwt.sign({ sub: 'user-1' }, secret, { expiresIn: -1 });

    assert.equal(verifyTokenSubject(invalidSignature, secret), undefined);
    assert.equal(verifyTokenSubject(noSubject, secret), undefined);
    assert.equal(verifyTokenSubject(expired, secret), undefined);
  });

  it('rejects tokens without an expiration claim', () => {
    const noExp = jwt.sign({ sub: 'user-1', role: 'admin' }, secret);
    assert.equal(verifyTokenSubject(noExp, secret), undefined);
  });
});
