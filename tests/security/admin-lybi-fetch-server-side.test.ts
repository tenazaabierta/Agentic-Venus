import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

test("admin LYBI fetch button uses server-side fetch path only", () => {
  const file = path.join(process.cwd(), "app/admin/AdminFetchForm.tsx");
  const source = readFileSync(file, "utf8");

  assert.doesNotMatch(source, /dapp\.mayz\.io\/api\/prices\/get-priceADAx1e6/);
  assert.doesNotMatch(source, /fetchMayzNavAdaFromBrowser/);
  assert.match(source, /action="\/api\/admin\/dashboard\/fetch"/);
});
