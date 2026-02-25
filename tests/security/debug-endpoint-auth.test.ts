import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

// ── SEC-002: Debug endpoints must require authentication ────────────────────
// Unauthenticated debug routes expose internal API endpoints, price logic, and
// timing data.  Every debug/diagnostic endpoint must require at minimum admin
// authentication.

const DEBUG_ROUTES = [
  "app/api/lybi-price/debug/route.ts",
  "app/api/debug/dashboard-latency/route.ts",
];

test("all debug routes require admin or authenticated user", () => {
  for (const relativePath of DEBUG_ROUTES) {
    const file = path.join(process.cwd(), relativePath);
    const source = readFileSync(file, "utf8");
    const hasAuth =
      source.includes("requireAdmin(") ||
      source.includes("requireAdminAction(") ||
      source.includes("requireAuth(") ||
      source.includes("requireAuthAction(");
    assert.ok(
      hasAuth,
      `${relativePath} is missing an authentication check (requireAdmin / requireAuth)`,
    );
  }
});

test("lybi-price debug route requires admin role", () => {
  const src = readFileSync(
    path.join(process.cwd(), "app/api/lybi-price/debug/route.ts"),
    "utf8",
  );
  assert.match(
    src,
    /requireAdmin\(/,
    "lybi-price/debug must call requireAdmin() — not just requireAuth()",
  );
});
