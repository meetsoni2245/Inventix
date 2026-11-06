/**
 * HTTP client for the Python FastAPI AI service.
 *
 * Proxies requests from the Express backend to the AI service.
 * Express remains the business-data authority — the AI service
 * never accesses SQLite/Drizzle directly.
 */
import { env } from '../config/env';
import { AppError } from './errors';
import { createAiServiceToken } from './ai-service-token';

interface AiServiceRequestOptions {
  path: string;
  body: unknown;
  organizationId: string;
  timeoutMs?: number;
}

function formatAiDetail(detail: unknown): string {
  if (typeof detail === 'string') {
    return detail;
  }

  if (Array.isArray(detail)) {
    return detail
      .map((item) => {
        if (item && typeof item === 'object' && 'msg' in item) {
          const loc = Array.isArray((item as { loc?: unknown }).loc)
            ? (item as { loc: unknown[] }).loc.join('.')
            : '';
          const msg = String((item as { msg: unknown }).msg);
          return loc ? `${loc}: ${msg}` : msg;
        }
        return JSON.stringify(item);
      })
      .join('; ');
  }

  if (detail && typeof detail === 'object') {
    return JSON.stringify(detail);
  }

  return 'Unknown AI service error';
}

/**
 * Send a POST request to the AI service and return the parsed JSON response.
 *
 * Uses Node's built-in fetch (Node 18+). Falls back to a clear error
 * message if the AI service is unreachable or returns an error.
 */
export async function callAiService<T = unknown>(options: AiServiceRequestOptions): Promise<T> {
  const { path, body, organizationId, timeoutMs = env.AI_REQUEST_TIMEOUT_MS } = options;
  const url = `${env.AI_SERVICE_URL}${path}`;
  let serviceToken: string;
  try {
    serviceToken = createAiServiceToken(organizationId);
  } catch {
    throw new AppError('AI service authentication is unavailable', 503);
  }

  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${serviceToken}`,
        'X-Organization-ID': organizationId,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });

    if (!response.ok) {
      let detail = 'Unknown AI service error';
      try {
        const errBody = (await response.json()) as { detail?: unknown };
        detail = formatAiDetail(errBody.detail);
      } catch {
        // response body is not JSON — use generic message
      }

      const statusCode = response.status === 422 || response.status === 400 ? 400 : 502;
      throw new AppError(`AI service returned ${response.status}: ${detail}`, statusCode);
    }

    return (await response.json()) as T;
  } catch (err) {
    if (timedOut || (err instanceof Error && err.name === 'AbortError')) {
      throw new AppError('AI service request timed out', 504);
    }
    if (err instanceof AppError) {
      throw err;
    }
    throw new AppError('AI service is unavailable', 502);
  } finally {
    clearTimeout(timer);
  }
}
