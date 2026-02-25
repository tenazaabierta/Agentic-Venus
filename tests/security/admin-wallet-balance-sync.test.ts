import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

test("admin page refreshes wallet balances on load and shows balances in users table", () => {
  const file = path.join(process.cwd(), "app/admin/page.tsx");
  const source = readFileSync(file, "utf8");

  assert.match(source, /refreshWalletBalancesForAdminLogin/);
  assert.match(source, /getAddressBalanceSnapshot\(address,\s*\{\s*forceRefresh:\s*true\s*\}\)/);
  assert.match(source, /INSERT INTO user_balance_snapshots/);
  assert.match(source, /LYBI:\s*<strong>/);
  assert.match(source, /ADA:\s*<strong>/);
  assert.match(source, /USD est:/);
});

