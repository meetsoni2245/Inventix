import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { emptyOptionalEnvironmentValue } from './env-values';

describe('optional environment values', () => {
  it('treats Compose-provided empty optional values as unset', () => {
    assert.equal(emptyOptionalEnvironmentValue(''), undefined);
  });

  it('preserves configured values', () => {
    assert.equal(emptyOptionalEnvironmentValue('admin@example.test'), 'admin@example.test');
    assert.equal(emptyOptionalEnvironmentValue(undefined), undefined);
  });
});
