import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

function source(relativePath: string): string {
  return readFileSync(path.join(process.cwd(), relativePath), "utf8");
}

test("admin auth route supports ambassador enable/disable actions", () => {
  const routeSource = source("app/api/admin/users/[id]/auth/route.ts");
  assert.match(routeSource, /set_ambassador_on/);
  assert.match(routeSource, /set_ambassador_off/);
  assert.match(routeSource, /SET is_ambassador = \$2/);
});
