import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { registerUser, loginUser } from './service';
import * as repository from './repository';
import { ConflictError, NotFoundError } from '../../utils/errors';

// Helper to reset DB state for each test (using test DB guard)
import { deleteFixtureDatabaseAndSidecars } from '../../test-support/test-db-cleanup';
import { TEST_DB_DIR, TEST_DB_PATH } from '../../utils/test-db-guard';

beforeEach(() => {
  // Ensure a clean test database
  deleteFixtureDatabaseAndSidecars(TEST_DB_DIR, TEST_DB_PATH);
});

describe('Auth service registration and login flow', () => {
  it('registers a new user as active in non-production env', async () => {
    const name = 'Alice';
    const email = 'alice@example.com';
    const password = 'Secret123!';
    const user = await registerUser(name, email, password);
    assert.equal(user.email, email);
    // Directly query repository to verify isActive flag
    const stored = await repository.findByEmail(email);
    assert.equal(stored?.isActive, 1);
  });

  it('allows login immediately after registration in dev env', async () => {
    const name = 'Bob';
    const email = 'bob@example.com';
    const password = 'Passw0rd!';
    await registerUser(name, email, password);
    const result = await loginUser(email, password);
    assert.ok(result.token);
    assert.equal(result.user.email, email);
  });

  it('rejects login for inactive user when NODE_ENV=production', async () => {
    // Temporarily set NODE_ENV to production for registration
    const original = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      const email = 'carol@example.com';
      const password = 'Hidden123';
      await registerUser('Carol', email, password);
      // Reset env for login (login uses isActive flag, not env)
      const stored = await repository.findByEmail(email);
      assert.equal(stored?.isActive, 0);
      await assert.rejects(
        () => loginUser(email, password),
        (err: any) => err instanceof NotFoundError
      );
    } finally {
      process.env.NODE_ENV = original;
    }
  });

  it('throws ConflictError when registering duplicate email', async () => {
    const email = 'dup@example.com';
    const pwd = 'pwd';
    await registerUser('First', email, pwd);
    await assert.rejects(
      () => registerUser('Second', email, pwd),
      (err: any) => err instanceof ConflictError
    );
  });
});
