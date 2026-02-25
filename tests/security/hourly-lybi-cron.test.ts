import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

test("vercel cron schedules hourly LYBI price refresh", () => {
  const file = path.join(process.cwd(), "vercel.json");
  const json = JSON.parse(readFileSync(file, "utf8")) as {
    crons?: Array<{ path?: string; schedule?: string }>;
  };

  const hourly = (json.crons ?? []).find((c) => c.path === "/api/cron/hourly-lybi-price");
  assert.ok(hourly, "hourly LYBI cron route must be configured");
  assert.equal(hourly?.schedule, "0 * * * *");
});

test("hourly LYBI cron route enforces secret auth and calls refresh", () => {
  const file = path.join(process.cwd(), "app/api/cron/hourly-lybi-price/route.ts");
  const source = readFileSync(file, "utf8");

  assert.match(source, /process\.env\.CRON_SECRET/);
  assert.match(source, /authorization/);
  assert.match(source, /refreshLybiPriceNow\(/);
});
