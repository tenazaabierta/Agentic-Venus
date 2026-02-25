import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

test("passkey client stores backups and only reveals seed through explicit secure route", () => {
  const clientPath = path.join(process.cwd(), "src/lib/passkeyClient.ts");
  const source = readFileSync(clientPath, "utf8");
  assert.match(source, /fetch\("\/api\/me\/seed-backup\/store"/);
  assert.match(source, /fetch\("\/api\/me\/seed-backup\/reveal"/);
  assert.doesNotMatch(source, /fetch\("\/api\/me\/seed-backup\/restore"/);
  assert.match(source, /saveSeedInDeviceVault\(/);
});

test("seed backup routes require recent passkey re-auth proof", () => {
  const storeRoutePath = path.join(process.cwd(), "app/api/me/seed-backup/store/route.ts");
  const restoreRoutePath = path.join(process.cwd(), "app/api/me/seed-backup/restore/route.ts");
  const revealRoutePath = path.join(process.cwd(), "app/api/me/seed-backup/reveal/route.ts");
  const storeSource = readFileSync(storeRoutePath, "utf8");
  const restoreSource = readFileSync(restoreRoutePath, "utf8");
  const revealSource = readFileSync(revealRoutePath, "utf8");

  assert.match(storeSource, /readPasskeyRestoreSession/);
  assert.match(restoreSource, /readPasskeyRestoreSession/);
  assert.match(revealSource, /readPasskeyRestoreSession/);
  assert.match(storeSource, /passkey_reauth_required/);
  assert.match(restoreSource, /passkey_reauth_required/);
  assert.match(revealSource, /passkey_reauth_required/);
});

test("seed backup restore route does not return plaintext mnemonic", () => {
  const restoreRoutePath = path.join(process.cwd(), "app/api/me/seed-backup/restore/route.ts");
  const source = readFileSync(restoreRoutePath, "utf8");
  assert.doesNotMatch(source, /mnemonic:/);
  assert.match(source, /recoverRequired:\s*true/);
});
