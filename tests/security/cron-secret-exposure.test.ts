import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

// ── SEC-003: CRON_SECRET must not be readable from URL query parameters ─────
// Query parameters appear in access logs, CDN logs, browser history and
// Referer headers.  Secrets must be transmitted via headers only.

test("cron endpoint does not accept secret via URL query parameter", () => {
  const src = readFileSync(
    path.join(process.cwd(), "app/api/cron/hourly-lybi-price/route.ts"),
    "utf8",
  );
  // Must not have a searchParams / query-param token check
  assert.doesNotMatch(
    src,
    /searchParams\.get\s*\(\s*["']token["']\s*\)/,
    "cron route must not accept CRON_SECRET via URL query parameter",
  );
});

test("cron endpoint accepts secret only via Authorization Bearer header", () => {
  const src = readFileSync(
    path.join(process.cwd(), "app/api/cron/hourly-lybi-price/route.ts"),
    "utf8",
  );
  assert.match(
    src,
    /authorization/i,
    "cron route must check the Authorization header",
  );
  assert.match(
    src,
    /Bearer/,
    "cron route must use Bearer token scheme",
  );
});
