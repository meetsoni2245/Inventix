import { apiFetch } from '../../lib/api';
import type { User } from '../../types';

export async function getUsers(): Promise<User[]> {
  return apiFetch<User[]>('/api/users');
}

export async function getUserById(id: string): Promise<User> {
  return apiFetch<User>(`/api/users/${encodeURIComponent(id)}`);
}

export async function updateUser(
  id: string,
  input: { name?: string; role?: string }
): Promise<User> {
  return apiFetch<User>(`/api/users/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(input),
  });
}

export async function deleteUser(id: string): Promise<User> {
  return apiFetch<User>(`/api/users/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}
