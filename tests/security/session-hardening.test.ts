import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

const passkeysSource = readFileSync(
  path.resolve(process.cwd(), "src/lib/passkeys.ts"),
  "utf8",
);

const authSource = readFileSync(
  path.resolve(process.cwd(), "src/lib/auth.ts"),
  "utf8",
);

const envSource = readFileSync(
  path.resolve(process.cwd(), "src/lib/env.ts"),
  "utf8",
);

// SEC-006: Passkey cookie Secure flag must be derived from APP_ORIGIN protocol, not NODE_ENV alone.
test("SEC-006: secureCookiesEnabled checks APP_ORIGIN protocol before falling back to NODE_ENV", () => {
  assert.match(
    passkeysSource,
    /APP_ORIGIN/,
    "passkeys.ts must check APP_ORIGIN to determine Secure cookie flag",
  );
  assert.match(
    passkeysSource,
    /startsWith\s*\(\s*['"]https:\/\//,
    "Secure cookie must be enabled when APP_ORIGIN starts with https://",
  );
  assert.match(
    envSource,
    /APP_ORIGIN/,
    "APP_ORIGIN must be declared in the env schema",
  );
});

// SEC-007: JWT lifetime must not exceed 7 days.
test("SEC-007: JWT expiration is at most 7 days", () => {
  assert.match(
    authSource,
    /setExpirationTime\(\s*["']7d["']\s*\)/,
    "JWT must expire in 7 days — 30d was too long",
  );
  // Cookie maxAge should match: 7 days = 604800 seconds.
  assert.match(
    authSource,
    /maxAge:\s*60\s*\*\s*60\s*\*\s*24\s*\*\s*7/,
    "Auth cookie maxAge must reflect 7-day lifetime",
  );
});
