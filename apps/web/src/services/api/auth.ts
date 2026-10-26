import { apiFetch } from '../../lib/api';
import type { LoginInput, LoginResponse, RegisterInput, User } from '../../types';

export async function login(input: LoginInput): Promise<LoginResponse> {
  return apiFetch<LoginResponse>('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function register(input: RegisterInput): Promise<User> {
  return apiFetch<User>('/api/auth/register', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}
