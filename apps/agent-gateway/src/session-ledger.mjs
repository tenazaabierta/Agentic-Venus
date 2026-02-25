import { AgentError } from './errors.mjs';

export class SessionLedger {
  constructor() {
    /** @type {Map<string, { createdAt: number; expiresAt: number; totalNotionalUsd: number }>} */
    this.sessions = new Map();
  }

  /**
   * @param {{ sessionId: string; ttlSeconds: number; now?: number }} input
   */
  getOrInit(input) {
    const now = input.now ?? Date.now();
    const existing = this.sessions.get(input.sessionId);

    if (existing) {
      if (existing.expiresAt < now) {
        this.sessions.delete(input.sessionId);
      } else {
        return existing;
      }
    }

    const next = {
      createdAt: now,
      expiresAt: now + input.ttlSeconds * 1000,
      totalNotionalUsd: 0,
    };
    this.sessions.set(input.sessionId, next);
    return next;
  }

  /**
   * @param {{ sessionId: string; ttlSeconds: number; amountUsd: number; maxSessionNotionalUsd: number; now?: number }} input
   */
  recordSpend(input) {
    const session = this.getOrInit({
      sessionId: input.sessionId,
      ttlSeconds: input.ttlSeconds,
      now: input.now,
    });

    const nextTotal = session.totalNotionalUsd + input.amountUsd;
    if (nextTotal > input.maxSessionNotionalUsd) {
      throw new AgentError({
        status: 403,
        code: 'SESSION_CAP_EXCEEDED',
        message: 'Session notional cap exceeded',
        details: {
          sessionId: input.sessionId,
          limit: input.maxSessionNotionalUsd,
          observed: nextTotal,
        },
      });
    }

    session.totalNotionalUsd = nextTotal;
    return session;
  }
}
