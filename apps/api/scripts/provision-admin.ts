import { fileURLToPath } from 'node:url';
import path from 'node:path';

export type ProvisionableAccount = {
  id: string;
  email: string;
};

export type AdminProvisioningRepository = {
  findAllByEmail(email: string): Promise<ProvisionableAccount[]>;
  setRole(id: string, role: 'admin'): Promise<ProvisionableAccount | undefined>;
};

export function selectProvisioningAccount(
  matches: readonly ProvisionableAccount[],
  expectedUserId: string
): ProvisionableAccount {
  if (matches.length === 0) {
    throw new Error('No existing account matches the supplied email');
  }
  if (matches.length !== 1) {
    throw new Error(
      'Multiple accounts match the supplied email; refusing to provision an administrator'
    );
  }
  if (matches[0].id !== expectedUserId.trim()) {
    throw new Error('The matched account ID does not match the confirmed account ID');
  }
  return matches[0];
}

export async function provisionAdmin(
  email: string,
  expectedUserId: string,
  repository?: AdminProvisioningRepository
): Promise<ProvisionableAccount> {
  const normalizedEmail = email.trim();
  const confirmedUserId = expectedUserId.trim();
  if (!normalizedEmail || !confirmedUserId) {
    throw new Error('An account email and confirmed account ID are required');
  }

  let provisioningRepository = repository;
  if (!provisioningRepository) {
    const [authRepository, usersRepository] = await Promise.all([
      import('../src/modules/auth/repository'),
      import('../src/modules/users/repository'),
    ]);
    provisioningRepository = {
      findAllByEmail: authRepository.findAllByEmail,
      setRole: usersRepository.setRole,
    };
  }

  const matches = await provisioningRepository.findAllByEmail(normalizedEmail);
  const account = selectProvisioningAccount(matches, confirmedUserId);
  const admin = await provisioningRepository.setRole(account.id, 'admin');
  if (!admin) {
    throw new Error('The account could not be provisioned');
  }

  return { id: admin.id, email: admin.email };
}

async function main(): Promise<void> {
  const [email, expectedUserId, confirmation, ...unexpectedArguments] = process.argv.slice(2);
  if (!email || !expectedUserId || confirmation !== '--confirm' || unexpectedArguments.length > 0) {
    console.error(
      'Usage: npm run db:provision-admin -- <existing-account-email> <confirmed-account-id> --confirm'
    );
    process.exitCode = 1;
    return;
  }

  try {
    const admin = await provisionAdmin(email, expectedUserId);
    console.info(
      JSON.stringify({
        event: 'admin_account_provisioned',
        userId: admin.id,
        email: admin.email,
        timestamp: new Date().toISOString(),
      })
    );
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Admin provisioning failed');
    process.exitCode = 1;
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  void main();
}
