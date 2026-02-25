import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

test("next config does not emit a static CSP header", () => {
  const configPath = path.join(process.cwd(), "next.config.mjs");
  const source = readFileSync(configPath, "utf8");
  assert.doesNotMatch(source, /Content-Security-Policy/);
});

test("middleware emits nonce-based strict CSP for production", () => {
  const middlewarePath = path.join(process.cwd(), "middleware.ts");
  const source = readFileSync(middlewarePath, "utf8");
  assert.match(source, /script-src 'self' 'nonce-\$\{nonce\}' 'strict-dynamic'/);
  assert.match(source, /requestHeaders\.set\("x-nonce", nonce\)/);
  assert.match(source, /response\.headers\.set\("Content-Security-Policy", csp\)/);
  assert.match(source, /"\/\(\(\?!api\|_next\/static\|_next\/image\|favicon\.ico\)\.\*\)"/);
});

test("root layout forces dynamic rendering for CSP nonce support", () => {
  const layoutPath = path.join(process.cwd(), "app/layout.tsx");
  const source = readFileSync(layoutPath, "utf8");
  assert.match(source, /export const dynamic = "force-dynamic"/);
  assert.match(source, /headers\(\)/);
});
