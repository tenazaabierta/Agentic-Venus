import type { NextRequest } from "next/server";
import { getPool } from "./db";
import { getClientIp } from "./rateLimit";

export type AuthMethod = "PIN" | "PASSKEY";

export async function recordAuthEvent(input: {
  req: NextRequest;
  method: AuthMethod;
  succeeded: boolean;
  userId?: number | null;
  identifier?: string | null;
  failureReason?: string | null;
}): Promise<void> {
  const pool = getPool();
  await pool.query(
    `INSERT INTO auth_events (
      user_id, identifier, auth_method, succeeded, failure_reason, ip, user_agent
    ) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [
      input.userId ?? null,
      input.identifier ?? null,
      input.method,
      input.succeeded,
      input.failureReason ?? null,
      getClientIp(input.req),
      input.req.headers.get("user-agent") ?? null,
    ],
  );
}
