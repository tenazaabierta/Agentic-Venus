import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

function source(relativePath: string): string {
  return readFileSync(path.join(process.cwd(), relativePath), "utf8");
}

test("db schema includes ambassador mode and referral aliases table", () => {
  const dbSource = source("src/lib/db.ts");
  assert.match(dbSource, /is_ambassador\s+BOOLEAN/i);
  assert.match(dbSource, /CREATE TABLE IF NOT EXISTS user_referral_aliases/i);
  assert.match(dbSource, /UNIQUE\(owner_user_id,\s*referred_user_id\)/i);
});

test("referral alias endpoint authorizes only owner referral tree and upserts aliases", () => {
  const aliasRoute = source("app/api/me/referral/alias/route.ts");
  assert.match(aliasRoute, /WITH RECURSIVE referral_tree/i);
  assert.match(aliasRoute, /referred_user_not_accessible/i);
  assert.match(aliasRoute, /ON CONFLICT \(owner_user_id, referred_user_id\)/i);
});

test("referral payload hydrates missing zero snapshots from chain for recent referrals", () => {
  const referralSource = source("src/lib/referral.ts");
  assert.match(referralSource, /hydrateRowsFromChainIfMissing/);
  assert.match(referralSource, /getAddressBalanceSnapshot/);
  assert.match(referralSource, /forceRefresh:\s*true/);
  assert.match(referralSource, /persistHydratedSnapshots/);
  assert.match(referralSource, /INSERT INTO user_balance_snapshots/);
  assert.match(referralSource, /ON CONFLICT \(user_id, snapshot_date\)/);
});
