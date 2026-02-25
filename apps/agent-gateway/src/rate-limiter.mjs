import { AgentError } from './errors.mjs';

export class InMemoryRateLimiter {
  constructor() {
    /** @type {Map<string, number[]>} */
    this.bucketHits = new Map();
  }

  /**
   * @param {{ key: string; limit: number; windowMs?: number; now?: number }} input
   */
  check(input) {
    const now = input.now ?? Date.now();
    const windowMs = input.windowMs ?? 60_000;
    const hits = this.bucketHits.get(input.key) ?? [];
    const filtered = hits.filter(ts => now - ts < windowMs);

    if (filtered.length >= input.limit) {
      throw new AgentError({
        status: 429,
        code: 'RATE_LIMIT_EXCEEDED',
        message: 'Rate limit exceeded',
        details: {
          key: input.key,
          limit: input.limit,
          windowMs,
        },
      });
    }

    filtered.push(now);
    this.bucketHits.set(input.key, filtered);
  }
}
