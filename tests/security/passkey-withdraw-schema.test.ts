import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

const dbSourcePath = path.resolve(process.cwd(), "src/lib/db.ts");

test("db schema includes replay-protection tables for passkey and withdraw intents", () => {
  const source = readFileSync(dbSourcePath, "utf8");
  assert.match(source, /CREATE TABLE IF NOT EXISTS passkey_challenge_nonces/);
  assert.match(source, /CREATE TABLE IF NOT EXISTS withdraw_intents/);
  assert.match(source, /CREATE TABLE IF NOT EXISTS rate_limit_buckets/);
  assert.match(source, /CREATE TABLE IF NOT EXISTS withdraw_transactions/);
  assert.match(source, /idx_passkey_nonces_exp/);
  assert.match(source, /idx_withdraw_intents_exp/);
  assert.match(source, /idx_rate_limit_buckets_exp/);
  assert.match(source, /idx_withdraw_transactions_status_submitted/);
});
