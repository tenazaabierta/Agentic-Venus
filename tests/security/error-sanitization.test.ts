import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

const meRoutePath = path.resolve(process.cwd(), "app/api/me/route.ts");
const dashboardRoutePath = path.resolve(process.cwd(), "app/api/dashboard/route.ts");
const withdrawSubmitRoutePath = path.resolve(process.cwd(), "app/api/me/withdraw/submit/route.ts");

test("public API routes do not leak raw internal error details", () => {
  const meSource = readFileSync(meRoutePath, "utf8");
  const dashboardSource = readFileSync(dashboardRoutePath, "utf8");
  const withdrawSubmitSource = readFileSync(withdrawSubmitRoutePath, "utf8");

  assert.ok(
    !/INTERNAL_ERROR["']\s*,\s*detail/i.test(meSource),
    "GET /api/me must not return internal error detail payloads",
  );
  assert.ok(
    !/INTERNAL_ERROR["']\s*,\s*detail/i.test(dashboardSource),
    "GET /api/dashboard must not return internal error detail payloads",
  );
  assert.ok(
    !/withdraw_submit_failed["']\s*,\s*detail/i.test(withdrawSubmitSource),
    "POST /api/me/withdraw/submit must not expose upstream provider raw error bodies",
  );
});
