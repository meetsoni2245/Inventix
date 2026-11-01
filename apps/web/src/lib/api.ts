import { getToken } from './auth';

export class ApiError extends Error {
  constructor(
    message: string,
    public status: number
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

async function apiFetchWithOrganization<T>(
  path: string,
  options: RequestInit,
  organizationId: string | null
): Promise<T> {
  const headers = new Headers(options.headers);
  headers.delete('x-organization-id');
  headers.set('Content-Type', 'application/json');

  const token = getToken();
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }

  if (organizationId) {
    headers.set('x-organization-id', organizationId);
  }

  const response = await fetch(path, { ...options, headers });
  const text = await response.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { error: { message: text } };
    }
  }

  if (!response.ok) {
    const body = data as { error?: { message?: string }; detail?: string } | null;
    const message =
      body?.error?.message ??
      (typeof body?.detail === 'string' ? body.detail : null) ??
      `Request failed (${response.status})`;
    throw new ApiError(message, response.status);
  }

  return data as T;
}

export async function apiFetch<T>(path: string, options: RequestInit = {}): Promise<T> {
  return apiFetchWithOrganization(path, options, null);
}

export async function tenantApiFetch<T>(
  path: string,
  organizationId: string,
  options: RequestInit = {}
): Promise<T> {
  const selectedOrganizationId = organizationId.trim();
  if (!selectedOrganizationId) {
    throw new ApiError('Select an organization before requesting tenant data', 400);
  }

  return apiFetchWithOrganization(path, options, selectedOrganizationId);
}
