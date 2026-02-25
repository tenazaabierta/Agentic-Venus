import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

function source(relativePath: string): string {
  return readFileSync(path.join(process.cwd(), relativePath), "utf8");
}

test("login keeps first screen clean and opens invitation input only after Create Account click", () => {
  const loginSource = source("app/login/page.tsx");
  assert.match(loginSource, /const \[createFlowOpen,\s*setCreateFlowOpen\] = useState\(false\)/);
  assert.match(loginSource, /!createFlowOpen \?\s*\(/);
  assert.match(loginSource, /onClick=\{openCreateFlow\}/);
  assert.match(loginSource, /t\.login\.invitationCode/);
});

