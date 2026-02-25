import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

const ENDPOINTS = [
  "app/api/me/password/route.ts",
  "app/api/me/profile/route.ts",
  "app/api/me/wallet/route.ts",
  "app/api/me/route.ts",
  "app/api/dashboard/route.ts",
];

test("sensitive account endpoints enforce server-side rate limiting", () => {
  for (const relativePath of ENDPOINTS) {
    const file = path.join(process.cwd(), relativePath);
    const source = readFileSync(file, "utf8");
    assert.match(source, /consumeRateLimitDistributed\(/, `${relativePath} is missing consumeRateLimitDistributed`);
    assert.match(source, /getClientIp\(/, `${relativePath} is missing getClientIp`);
  }
});
