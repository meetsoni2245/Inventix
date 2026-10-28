import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { updateUserSchema } from './schema';

describe('user profile update schema', () => {
  it('accepts profile fields', () => {
    assert.deepEqual(updateUserSchema.parse({ name: 'Updated Name' }), {
      name: 'Updated Name',
    });
  });

  it('rejects role assignment and other unexpected fields', () => {
    assert.equal(updateUserSchema.safeParse({ name: 'User', role: 'admin' }).success, false);
    assert.equal(
      updateUserSchema.safeParse({ passwordHash: 'attacker-controlled' }).success,
      false
    );
  });
});
