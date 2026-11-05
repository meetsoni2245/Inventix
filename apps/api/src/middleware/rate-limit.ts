import type { RequestHandler, Request } from 'express';

interface RateLimitOptions {
  windowMs: number;
  max: number;
  message?: string;
}

interface ClientRecord {
  count: number;
  resetTime: number;
}

const clients = new Map<string, ClientRecord>();

const IPV4_REGEX = /^(?:(?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)\.){3}(?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)$/;
const IPV6_REGEX = /^(?:[0-9a-fA-F]{1,4}:){7}[0-9a-fA-F]{1,4}$/;

function isValidIp(ip: string): boolean {
  return IPV4_REGEX.test(ip) || IPV6_REGEX.test(ip) || ip === '::1' || ip === '127.0.0.1';
}

function getClientKey(req: Request): string {
  // When trust proxy is configured, req.ip returns the first IP from X-Forwarded-For
  // This is the client IP added by the trusted proxy (nginx)
  // We trust req.ip because trust proxy = 1 is set in app-factory.ts
  const ip = req.ip;
  if (ip && isValidIp(ip)) {
    return ip;
  }
  // Fallback to socket remoteAddress (direct connections without proxy)
  const socketIp = req.socket?.remoteAddress;
  if (socketIp && isValidIp(socketIp)) {
    return socketIp;
  }
  return 'unknown';
}

function cleanupExpired(now: number): void {
  for (const [key, record] of clients.entries()) {
    if (now > record.resetTime) {
      clients.delete(key);
    }
  }
}

export function rateLimit(options: RateLimitOptions): RequestHandler {
  return (req, res, next) => {
    const now = Date.now();
    cleanupExpired(now);

    const key = getClientKey(req);
    let record = clients.get(key);

    if (!record || now > record.resetTime) {
      record = { count: 0, resetTime: now + options.windowMs };
      clients.set(key, record);
    }

    record.count += 1;

    if (record.count > options.max) {
      const retryAfter = Math.max(1, Math.ceil((record.resetTime - now) / 1000));
      res.set('Retry-After', String(retryAfter));
      res.status(429).json({
        error: {
          message: options.message ?? 'Too many requests, please try again later',
        },
      });
      return;
    }

    next();
  };
}

export { type ClientRecord };
