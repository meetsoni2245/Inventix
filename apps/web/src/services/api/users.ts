import { apiFetch } from '../../lib/api';
import type { PublicUser } from '@inventix/shared-types';

export async function getUsers(): Promise<PublicUser[]> {
  return apiFetch<PublicUser[]>('/api/users');
}

export async function getUserById(id: string): Promise<PublicUser> {
  return apiFetch<PublicUser>(`/api/users/${encodeURIComponent(id)}`);
}

export async function updateUser(
  id: string,
  input: { name?: string; role?: string }
): Promise<PublicUser> {
  return apiFetch<PublicUser>(`/api/users/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(input),
  });
}

export async function deleteUser(id: string): Promise<PublicUser> {
  return apiFetch<PublicUser>(`/api/users/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}
