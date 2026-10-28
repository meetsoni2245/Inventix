import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { resolveJwtSecret } from './jwt-secret';

describe('JWT secret configuration', () => {
  it('requires a configured secret in production without disclosing its value', () => {
    assert.throws(
      () => resolveJwtSecret('production'),
      /JWT_SECRET must be configured with at least 32 characters in production/
    );
  });

  it('keeps a development fallback outside production', () => {
    assert.equal(resolveJwtSecret('development'), resolveJwtSecret('test'));
  });

  it('uses an explicitly configured secret', () => {
    const secret = 'a-configured-secret-that-is-at-least-32-characters';
    assert.equal(resolveJwtSecret('production', secret), secret);
  });

  it('rejects secrets shorter than the minimum without disclosing them', () => {
    const shortSecret = 'secret-value-that-is-too-short';
    assert.throws(
      () => resolveJwtSecret('production', shortSecret),
      (error: unknown) => {
        assert.match(String(error), /JWT_SECRET must be at least 32 characters/);
        assert.equal(String(error).includes(shortSecret), false);
        return true;
      }
    );
  });

  it('rejects the development fallback when explicitly supplied in production', () => {
    const developmentSecret = resolveJwtSecret('development');
    assert.throws(
      () => resolveJwtSecret('production', developmentSecret),
      /must not use the development secret/
    );
  });
});
