import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import path from "node:path";

function read(relativePath: string): string {
  return readFileSync(path.join(process.cwd(), relativePath), "utf8");
}

test("seed backup secret strategy prefers dedicated key, then JWT, then derived compatibility key", () => {
  const src = read("src/lib/seedBackup.ts");
  assert.match(src, /process\.env\.SEED_BACKUP_SECRET/);
  assert.match(src, /process\.env\.JWT_SECRET/);
  assert.match(src, /createHash\("sha256"\)/);
  assert.match(src, /cashbridge-seed-backup-compat/);
});

test("passkey challenge secret strategy prefers dedicated key, then JWT, then derived compatibility key", () => {
  const src = read("src/lib/passkeyChallengeToken.ts");
  assert.match(src, /process\.env\.PASSKEY_CHALLENGE_SECRET/);
  assert.match(src, /process\.env\.JWT_SECRET/);
  assert.match(src, /createHash\("sha256"\)/);
  assert.match(src, /cashbridge-passkey-challenge-compat/);
});

test("passkey restore secret strategy prefers dedicated key, then JWT, then derived compatibility key", () => {
  const src = read("src/lib/passkeyRestoreToken.ts");
  assert.match(src, /process\.env\.PASSKEY_CHALLENGE_SECRET/);
  assert.match(src, /process\.env\.JWT_SECRET/);
  assert.match(src, /createHash\("sha256"\)/);
  assert.match(src, /cashbridge-passkey-restore-compat/);
});

test("env schema keeps dedicated secrets optional for backward compatibility", () => {
  const src = read("src/lib/env.ts");
  const seedLine = src.split("\n").find((l) => l.includes("SEED_BACKUP_SECRET:"));
  const passkeyLine = src.split("\n").find((l) => l.includes("PASSKEY_CHALLENGE_SECRET:"));
  assert.ok(seedLine, "SEED_BACKUP_SECRET not found in env.ts");
  assert.ok(passkeyLine, "PASSKEY_CHALLENGE_SECRET not found in env.ts");
  assert.ok(seedLine.includes(".optional()"), "SEED_BACKUP_SECRET must be optional in env.ts");
  assert.ok(passkeyLine.includes(".optional()"), "PASSKEY_CHALLENGE_SECRET must be optional in env.ts");
});

test("env schema still enforces JWT_SECRET minimum length 32", () => {
  const src = read("src/lib/env.ts");
  assert.match(src, /JWT_SECRET:\s*z\.string\(\)\.min\(32\)/);
});
