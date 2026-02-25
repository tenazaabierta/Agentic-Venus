import assert from "node:assert/strict";
import { test } from "node:test";
import { NextRequest } from "next/server";
import { requireSameOrigin } from "@/lib/csrf";

test("csrf guard allows same-origin POST", () => {
  const req = new NextRequest("https://cashbridge.example/api/test", {
    method: "POST",
    headers: {
      origin: "https://cashbridge.example",
      referer: "https://cashbridge.example/admin",
      "sec-fetch-site": "same-origin",
    },
  });

  const result = requireSameOrigin(req);
  assert.equal(result.ok, true);
});

test("csrf guard blocks cross-origin origin header", async () => {
  const req = new NextRequest("https://cashbridge.example/api/test", {
    method: "POST",
    headers: {
      origin: "https://evil.example",
    },
  });

  const result = requireSameOrigin(req);
  assert.equal(result.ok, false);
  assert.equal((result as { res: Response }).res.status, 403);
});

test("csrf guard blocks cross-site fetch site", async () => {
  const req = new NextRequest("https://cashbridge.example/api/test", {
    method: "POST",
    headers: {
      "sec-fetch-site": "cross-site",
    },
  });

  const result = requireSameOrigin(req);
  assert.equal(result.ok, false);
  assert.equal((result as { res: Response }).res.status, 403);
});
