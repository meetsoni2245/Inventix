import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  isProductColumnConflict,
  isSqliteConstraintError,
  isSqliteForeignKeyError,
} from './errors';

describe('isSqliteConstraintError', () => {
  it('returns true for a unique constraint error code', () => {
    assert.equal(isSqliteConstraintError({ code: 'SQLITE_CONSTRAINT_UNIQUE' }), true);
  });

  it('returns true for a foreign key constraint error code', () => {
    assert.equal(isSqliteConstraintError({ code: 'SQLITE_CONSTRAINT_FOREIGNKEY' }), true);
  });

  it('returns false for a message-only constraint error', () => {
    assert.equal(
      isSqliteConstraintError(new Error('UNIQUE constraint failed: products.sku')),
      false
    );
  });

  it('returns false for unrelated messages containing "constraint"', () => {
    assert.equal(
      isSqliteConstraintError(new Error('Constraint configuration is invalid')),
      false
    );
  });

  it('returns false for unrelated error codes', () => {
    assert.equal(isSqliteConstraintError({ code: 'SQLITE_BUSY' }), false);
  });

  it('returns false for malformed constraint codes', () => {
    assert.equal(isSqliteConstraintError({}), false);
    assert.equal(isSqliteConstraintError({ code: 123 }), false);
  });

  it('returns false for non-constraint errors', () => {
    assert.equal(isSqliteConstraintError(new Error('connection refused')), false);
    assert.equal(isSqliteConstraintError(null), false);
    assert.equal(isSqliteConstraintError(undefined), false);
  });
});

describe('isSqliteForeignKeyError', () => {
  it('returns true only for the SQLite foreign-key constraint code', () => {
    assert.equal(
      isSqliteForeignKeyError({ code: 'SQLITE_CONSTRAINT_FOREIGNKEY' }),
      true
    );
  });

  it('returns false for other SQLite constraint codes', () => {
    for (const code of [
      'SQLITE_CONSTRAINT',
      'SQLITE_CONSTRAINT_UNIQUE',
      'SQLITE_CONSTRAINT_NOTNULL',
      'SQLITE_CONSTRAINT_CHECK',
      'SQLITE_CONSTRAINT_PRIMARYKEY',
    ]) {
      assert.equal(isSqliteForeignKeyError({ code }), false);
    }
  });
});

describe('isProductColumnConflict', () => {
  it('recognizes qualified products SKU and barcode conflicts', () => {
    assert.equal(
      isProductColumnConflict('UNIQUE constraint failed: products.sku', 'sku'),
      true
    );
    assert.equal(
      isProductColumnConflict('UNIQUE constraint failed: products.barcode', 'barcode'),
      true
    );
    assert.equal(
      isProductColumnConflict('column products.sku is not unique', 'sku'),
      true
    );
    assert.equal(
      isProductColumnConflict('column products.barcode is not unique', 'barcode'),
      true
    );
  });

  it('does not classify unqualified or other-table conflicts as product conflicts', () => {
    for (const message of [
      'UNIQUE constraint failed: sku',
      'UNIQUE constraint failed: barcode',
      'column sku is not unique',
      'column barcode is not unique',
      'UNIQUE constraint failed: inventory.sku',
      'UNIQUE constraint failed: inventory.barcode',
      'column inventory.sku is not unique',
      'column inventory.barcode is not unique',
    ]) {
      assert.equal(isProductColumnConflict(message, 'sku'), false);
      assert.equal(isProductColumnConflict(message, 'barcode'), false);
    }
  });
});
