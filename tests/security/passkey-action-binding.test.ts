import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

const passkeyClientPath = path.resolve(process.cwd(), "src/lib/passkeyClient.ts");
const dashboardPath = path.resolve(process.cwd(), "app/components/UserDashboard.tsx");

test("withdraw action passkey flow is bound to an explicit account identifier", () => {
  const passkeyClientSource = readFileSync(passkeyClientPath, "utf8");
  const dashboardSource = readFileSync(dashboardPath, "utf8");

  assert.ok(
    passkeyClientSource.includes("passkey_identifier_required"),
    "passkey action flow must fail closed when no identifier is provided",
  );
  assert.ok(
    passkeyClientSource.includes("identifier: normalizedIdentifier"),
    "passkey action flow must send the explicit identifier to login/options",
  );
  assert.ok(
    dashboardSource.includes("authenticatePasskeyForAction(passkeyIdentifier)"),
    "withdraw flow must bind passkey auth to the current account identifier",
  );
});
