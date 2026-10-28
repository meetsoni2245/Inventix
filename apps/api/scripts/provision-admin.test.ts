import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { provisionAdmin, type AdminProvisioningRepository } from './provision-admin';

const accounts = [
  { id: 'account-1', email: 'operator@example.test' },
  { id: 'account-2', email: 'OPERATOR@example.test' },
];

function fakeRepository(matches: typeof accounts): {
  repository: AdminProvisioningRepository;
  promotions: string[];
} {
  const promotions: string[] = [];
  return {
    repository: {
      findAllByEmail: async () => matches,
      setRole: async (id) => {
        promotions.push(id);
        return matches.find((account) => account.id === id);
      },
    },
    promotions,
  };
}

describe('admin provisioning account selection', () => {
  it('refuses ambiguous case-insensitive matches without promoting either account', async () => {
    const { repository, promotions } = fakeRepository(accounts);

    await assert.rejects(
      provisionAdmin('operator@example.test', 'account-1', repository),
      /Multiple accounts match/
    );
    assert.deepEqual(promotions, []);
  });

  it('requires the selected account ID to match the operator confirmation', async () => {
    const { repository, promotions } = fakeRepository([accounts[0]]);

    await assert.rejects(
      provisionAdmin('operator@example.test', 'different-account', repository),
      /does not match the confirmed account ID/
    );
    assert.deepEqual(promotions, []);
  });

  it('promotes only a unique account whose ID was explicitly confirmed', async () => {
    const { repository, promotions } = fakeRepository([accounts[0]]);

    const result = await provisionAdmin(' operator@example.test ', ' account-1 ', repository);

    assert.deepEqual(result, accounts[0]);
    assert.deepEqual(promotions, ['account-1']);
  });

  it('rejects missing account identity before querying or promoting', async () => {
    const { repository, promotions } = fakeRepository([accounts[0]]);

    await assert.rejects(provisionAdmin('operator@example.test', ' ', repository), /required/);
    assert.deepEqual(promotions, []);
  });
  it('rejects zero matching accounts without promoting anyone', async () => {
    const { repository, promotions } = fakeRepository([]);

    await assert.rejects(
      provisionAdmin('missing@example.test', 'account-1', repository),
      /No existing account matches/
    );
    assert.deepEqual(promotions, []);
  });
});
