import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

const vaultPath = path.join(process.cwd(), "src/lib/deviceSeedVault.ts");

test("device seed vault uses indexeddb + webcrypto encryption at rest", () => {
  const source = readFileSync(vaultPath, "utf8");
  assert.match(source, /indexedDB\.open/);
  assert.match(source, /crypto\.subtle\.encrypt/);
  assert.match(source, /crypto\.subtle\.decrypt/);
  assert.match(source, /AES-GCM/);
});

test("device seed vault does not persist mnemonic in plaintext localStorage", () => {
  const source = readFileSync(vaultPath, "utf8");
  assert.doesNotMatch(source, /localStorage\.setItem\([^)]*mnemonic/i);
  assert.doesNotMatch(source, /localStorage\.setItem\([^)]*LEGACY_KEY_PREFIX/);
});
