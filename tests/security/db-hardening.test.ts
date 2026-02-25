import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

const dbSourcePath = path.resolve(process.cwd(), "src/lib/db.ts");

test("db schema bootstrap never hard-resets runtime data", () => {
  const source = readFileSync(dbSourcePath, "utf8");

  assert.ok(!/TRUNCATE TABLE\s+/i.test(source), "db bootstrap must never truncate public tables");
  assert.ok(!/hashPin\(\"ADMIN\"\)/.test(source), "db bootstrap must never set predictable admin credentials");
  assert.ok(!/runOneTimeHardReset/.test(source), "hard reset helper must not exist");
  assert.ok(!/rejectUnauthorized:\s*false/.test(source), "db connections must verify TLS certificates by default");
  assert.ok(/DATABASE_SSL_INSECURE_SKIP_VERIFY/.test(source), "temporary TLS bypass must be explicit and env-gated");
});
