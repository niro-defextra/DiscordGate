export interface RateLimitRule {
  maxRequests: number;
  windowMs: number;
}

interface Bucket {
  count: number;
  resetAt: number;
}

/** Sliding-bucket rate limiter supporting independent keys for IP, username, and Discord ID. */
export class RateLimiter {
  private readonly buckets = new Map<string, Bucket>();

  consume(key: string, rule: RateLimitRule, nowMs = Date.now()): { allowed: boolean; retryAfterSeconds: number } {
    const existing = this.buckets.get(key);
    if (!existing || existing.resetAt <= nowMs) {
      this.buckets.set(key, { count: 1, resetAt: nowMs + rule.windowMs });
      if (this.buckets.size > 10_000) {
        this.prune(nowMs);
      }
      return { allowed: true, retryAfterSeconds: 0 };
    }

    if (existing.count >= rule.maxRequests) {
      const retryAfterSeconds = Math.max(1, Math.ceil((existing.resetAt - nowMs) / 1000));
      return { allowed: false, retryAfterSeconds };
    }

    existing.count += 1;
    return { allowed: true, retryAfterSeconds: 0 };
  }

  private prune(nowMs: number): void {
    for (const [k, bucket] of this.buckets.entries()) {
      if (bucket.resetAt <= nowMs) {
        this.buckets.delete(k);
      }
    }
  }
}
