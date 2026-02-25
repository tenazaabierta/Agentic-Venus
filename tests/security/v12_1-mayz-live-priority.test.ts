import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

test("MAYZ header profiles prioritize simple requests before browser-like headers", () => {
  const source = readFileSync(path.join(process.cwd(), "src/lib/mayz.ts"), "utf8");
  const profilesIdx = source.indexOf("const MAYZ_REQUEST_HEADER_PROFILES");
  const simpleIdx = source.indexOf('Accept: "application/json, text/plain, */*"', profilesIdx);
  const fullIdx = source.indexOf("...HEADERS", profilesIdx);
  assert.ok(profilesIdx >= 0);
  assert.ok(simpleIdx >= 0);
  assert.ok(fullIdx >= 0);
  assert.ok(simpleIdx < fullIdx, "simple MAYZ request profile should be tried before full browser-like headers");
});

test("MAYZ fetch includes node:https transport fallback for serverless compatibility", () => {
  const source = readFileSync(path.join(process.cwd(), "src/lib/mayz.ts"), "utf8");
  assert.match(source, /import \* as https from "node:https"/);
  assert.match(source, /fetchTextWithHttps/);
  assert.match(source, /https\.request/);
});

test("dashboard price snapshot retries MAYZ live before falling back to cache", () => {
  const source = readFileSync(path.join(process.cwd(), "src/lib/lybiPriceSnapshot.ts"), "utf8");
  assert.match(source, /lybiAdaSnapshotFast/);
  assert.match(source, /if \(!lybiAdaSnapshot \|\| !\(lybiAdaSnapshot\.navAda > 0\)\)/);
  assert.match(source, /MAYZ_RETRY_TIMEOUT_MS/);
});

test("dashboard API gives price include enough budget for MAYZ retry path", () => {
  const source = readFileSync(path.join(process.cwd(), "app/api/dashboard/route.ts"), "utf8");
  assert.match(source, /const PRICE_TIMEOUT_MS = 6_500;/);
});
