import { apiFetch } from '../../lib/api';
import type {
  AuthResponse,
  LoginInput,
  LoginResponse,
  RegisterInput,
  RegisterResponse,
} from '@inventix/shared-types';

export async function login(input: LoginInput): Promise<LoginResponse> {
  return apiFetch<AuthResponse>('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function register(input: RegisterInput): Promise<RegisterResponse> {
  return apiFetch<RegisterResponse>('/api/auth/register', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}