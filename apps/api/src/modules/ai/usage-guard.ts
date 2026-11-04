import type { NextFunction, RequestHandler, Response } from 'express';
import type { OrganizationRequest } from '../../middleware/organization-context';

export interface AiUsagePolicy {
  windowMs: number;
  userRequestsPerWindow: number;
  organizationRequestsPerWindow: number;
  organizationConcurrentRequests: number;
}

interface WindowRecord {
  count: number;
  resetAt: number;
}

export class AiUsageGuard {
  private readonly userRequests = new Map<string, WindowRecord>();
  private readonly organizationRequests = new Map<string, WindowRecord>();
  private readonly organizationSlots = new Map<string, number>();

  constructor(private readonly policy: AiUsagePolicy) {}

  middleware(): RequestHandler {
    return (req, res, next) => this.limitRequest(req as OrganizationRequest, res, next);
  }

  async withOrganizationSlot<T>(organizationId: string, operation: () => Promise<T>): Promise<T> {
    if (!this.acquireSlot(organizationId)) {
      throw new AiUsageLimitError('AI organization concurrency limit reached');
    }

    try {
      return await operation();
    } finally {
      this.releaseSlot(organizationId);
    }
  }

  activeSlots(organizationId: string): number {
    return this.organizationSlots.get(this.organizationKey(organizationId)) ?? 0;
  }

  private limitRequest(req: OrganizationRequest, res: Response, next: NextFunction): void {
    // This is deliberately after authenticate and requireOrganizationContext. Both IDs are
    // derived from trusted server-side checks, never from user supplied identity headers.
    if (!req.user || !req.organization) {
      next(new Error('AI usage guard requires authenticated organization context'));
      return;
    }

    const now = Date.now();
    const userKey = this.userKey(req.organization.organizationId, req.user.id);
    const organizationKey = this.organizationKey(req.organization.organizationId);
    const userRecord = this.recordFor(this.userRequests, userKey, now);
    const organizationRecord = this.recordFor(this.organizationRequests, organizationKey, now);

    if (userRecord.count >= this.policy.userRequestsPerWindow) {
      this.reject(res, userRecord.resetAt, 'Too many AI requests for this user');
      return;
    }
    if (organizationRecord.count >= this.policy.organizationRequestsPerWindow) {
      this.reject(res, organizationRecord.resetAt, 'AI organization request budget exhausted');
      return;
    }

    // JavaScript executes this synchronous read/increment without an await, so requests in
    // one process cannot interleave between the check and increment.
    userRecord.count += 1;
    organizationRecord.count += 1;
    next();
  }

  private acquireSlot(organizationId: string): boolean {
    const key = this.organizationKey(organizationId);
    const active = this.organizationSlots.get(key) ?? 0;
    if (active >= this.policy.organizationConcurrentRequests) {
      return false;
    }
    this.organizationSlots.set(key, active + 1);
    return true;
  }

  private releaseSlot(organizationId: string): void {
    const key = this.organizationKey(organizationId);
    const active = this.organizationSlots.get(key) ?? 0;
    if (active <= 1) {
      this.organizationSlots.delete(key);
      return;
    }
    this.organizationSlots.set(key, active - 1);
  }

  private recordFor(records: Map<string, WindowRecord>, key: string, now: number): WindowRecord {
    const record = records.get(key);
    if (record && now < record.resetAt) {
      return record;
    }
    const replacement = { count: 0, resetAt: now + this.policy.windowMs };
    records.set(key, replacement);
    return replacement;
  }

  private userKey(organizationId: string, userId: string): string {
    return `ai:user:${organizationId.length}:${organizationId}:${userId.length}:${userId}`;
  }

  private organizationKey(organizationId: string): string {
    return `ai:organization:${organizationId.length}:${organizationId}`;
  }

  private reject(res: Response, resetAt: number, message: string): void {
    res.set('Retry-After', String(Math.max(1, Math.ceil((resetAt - Date.now()) / 1000))));
    res.status(429).json({ error: { message } });
  }
}

export class AiUsageLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AiUsageLimitError';
  }
}
