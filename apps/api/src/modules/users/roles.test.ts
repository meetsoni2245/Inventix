import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isUserRole } from './roles';

describe('user roles', () => {
  it('recognizes only the explicitly supported roles', () => {
    assert.equal(isUserRole('user'), true);
    assert.equal(isUserRole('staff'), true);
    assert.equal(isUserRole('admin'), true);
    assert.equal(isUserRole('superadmin'), false);
    assert.equal(isUserRole(''), false);
  });
});
