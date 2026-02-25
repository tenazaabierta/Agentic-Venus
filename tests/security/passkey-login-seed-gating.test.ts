import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

function readFunctionSection(source: string, functionName: string, nextFunctionName?: string): string {
  const start = source.indexOf(`export async function ${functionName}`);
  assert.ok(start >= 0, `${functionName} must exist`);
  if (!nextFunctionName) return source.slice(start);
  const end = source.indexOf(`export async function ${nextFunctionName}`, start);
  assert.ok(end > start, `${nextFunctionName} must exist after ${functionName}`);
  return source.slice(start, end);
}

test("login passkey flow does not force logout when local seed is missing", () => {
  const clientPath = path.join(process.cwd(), "src/lib/passkeyClient.ts");
  const source = readFileSync(clientPath, "utf8");
  const loginSection = readFunctionSection(source, "loginWithPasskey", "registerPasskeyForCurrentUser");
  assert.doesNotMatch(loginSection, /\/api\/auth\/logout/);
  assert.doesNotMatch(loginSection, /seed_not_found_on_device/);
  assert.match(loginSection, /clearActiveCredentialId\(\)/);
});

test("withdraw action passkey flow still fails closed when seed is missing", () => {
  const clientPath = path.join(process.cwd(), "src/lib/passkeyClient.ts");
  const source = readFileSync(clientPath, "utf8");
  const actionSection = readFunctionSection(source, "authenticatePasskeyForAction");
  assert.match(actionSection, /seed_not_found_on_device/);
});
