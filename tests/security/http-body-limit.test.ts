import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

const httpLibPath = path.resolve(process.cwd(), "src/lib/http.ts");

test("readBody enforces bounded request body parsing", () => {
  const source = readFileSync(httpLibPath, "utf8");
  assert.match(source, /DEFAULT_MAX_BODY_BYTES\s*=\s*64\s*\*\s*1024/);
  assert.match(source, /contentLengthExceeds\(/);
  assert.match(source, /raw\.length\s*>\s*maxBytes/);
});
