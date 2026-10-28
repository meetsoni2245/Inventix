import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { canDeleteUser, canReadUser, canUpdateUser } from './policy';

describe('user management policies', () => {
  const staff = { id: 'staff-1', role: 'staff' } as const;
  const admin = { id: 'admin-1', role: 'admin' } as const;

  it('allows users to read and update only their own profiles', () => {
    assert.equal(canReadUser(staff, 'staff-1'), true);
    assert.equal(canUpdateUser(staff, 'staff-1'), true);
    assert.equal(canReadUser(staff, 'other-user'), false);
    assert.equal(canUpdateUser(staff, 'other-user'), false);
  });

  it('allows administrators to read and update other profiles', () => {
    assert.equal(canReadUser(admin, 'other-user'), true);
    assert.equal(canUpdateUser(admin, 'other-user'), true);
  });

  it('limits deletion to administrators and prevents self-deletion', () => {
    assert.equal(canDeleteUser(staff, 'other-user'), false);
    assert.equal(canDeleteUser(admin, 'other-user'), true);
    assert.equal(canDeleteUser(admin, 'admin-1'), false);
  });
});
