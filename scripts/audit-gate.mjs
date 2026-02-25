#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

const ALLOWED_HIGH_BY_PACKAGE = new Map([
  [
    "next",
    new Set([
      "https://github.com/advisories/GHSA-9g9p-9gw9-jx7f",
      "https://github.com/advisories/GHSA-h25m-26qc-wcjf",
    ]),
  ],
]);

function runAuditJson() {
  const maxAttempts = 3;
  let lastError = "npm audit failed";

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    // Gate only production/runtime vulnerabilities.
    // Dev-tooling advisories (eslint, test tooling, etc.) should be handled separately.
    const run = spawnSync("npm", ["audit", "--omit=dev", "--json"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });

    const raw = run.stdout?.trim() || "";
    if (!raw) {
      const err = run.stderr?.trim() || "npm audit produced no JSON output";
      lastError = err;
      const transient = /ENOTFOUND|EAI_AGAIN|ECONNRESET|ETIMEDOUT|503|502|504/i.test(err);
      if (transient && attempt < maxAttempts) {
        console.warn(`[audit-gate] transient npm audit network error (attempt ${attempt}/${maxAttempts}): ${err}`);
        continue;
      }
      throw new Error(err);
    }

    try {
      return JSON.parse(raw);
    } catch (err) {
      const parseMessage = err instanceof Error ? err.message : "invalid JSON";
      lastError = `unable to parse npm audit JSON: ${parseMessage}`;
      if (attempt < maxAttempts) {
        console.warn(`[audit-gate] retrying npm audit after parse failure (attempt ${attempt}/${maxAttempts})`);
        continue;
      }
      throw new Error(lastError);
    }
  }

  throw new Error(lastError);
}

function loadPackageLock() {
  try {
    const raw = readFileSync("package-lock.json", "utf8");
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function normalizeNodePath(nodePath) {
  if (typeof nodePath !== "string") return "";
  return nodePath.replace(/^\.\//, "").replace(/^\/+/, "");
}

function isNodeDev(lock, nodePath) {
  if (!lock || typeof lock !== "object") return null;
  const packages = lock.packages;
  if (!packages || typeof packages !== "object") return null;

  const normalized = normalizeNodePath(nodePath);
  if (!normalized) return null;

  const record = packages[normalized];
  if (!record || typeof record !== "object") return null;
  if (typeof record.dev === "boolean") return record.dev;
  return null;
}

function isDevOnlyVulnerability(details, lock) {
  if (!details || typeof details !== "object") return false;
  if (details.dev === true) return true;

  const nodes = Array.isArray(details.nodes) ? details.nodes : [];
  if (nodes.length === 0) return false;

  let sawRuntime = false;
  for (const nodePath of nodes) {
    const dev = isNodeDev(lock, nodePath);
    if (dev === null) return false;
    if (!dev) {
      sawRuntime = true;
      break;
    }
  }
  return !sawRuntime;
}

function advisoryUrls(via) {
  if (!Array.isArray(via)) return [];
  const urls = [];
  for (const item of via) {
    if (!item || typeof item === "string") continue;
    if (typeof item.url === "string" && item.url.length > 0) urls.push(item.url);
  }
  return urls;
}

function isAllowedHigh(packageName, urls) {
  const allowed = ALLOWED_HIGH_BY_PACKAGE.get(packageName);
  if (!allowed) return false;
  if (urls.length === 0) return false;
  return urls.every((url) => allowed.has(url));
}

let report;
try {
  report = runAuditJson();
} catch (err) {
  const msg = err instanceof Error ? err.message : "audit_parse_failed";
  console.error(`[audit-gate] failed to run npm audit JSON: ${msg}`);
  process.exit(1);
}

if (!report || typeof report !== "object") {
  console.error("[audit-gate] invalid npm audit payload");
  process.exit(1);
}

if (typeof report.error === "object" && report.error) {
  const summary = typeof report.error.summary === "string" ? report.error.summary : "audit_error";
  console.error(`[audit-gate] npm audit error: ${summary}`);
  process.exit(1);
}

if (
  typeof report.message === "string"
  && (!report.vulnerabilities || typeof report.vulnerabilities !== "object")
) {
  console.error(`[audit-gate] npm audit did not return vulnerabilities payload: ${report.message}`);
  process.exit(1);
}

const vulnerabilities = report?.vulnerabilities && typeof report.vulnerabilities === "object"
  ? report.vulnerabilities
  : {};
const packageLock = loadPackageLock();

const blocking = [];
const allowed = [];

for (const [packageName, details] of Object.entries(vulnerabilities)) {
  if (!details || typeof details !== "object") continue;
  if (isDevOnlyVulnerability(details, packageLock)) continue;
  const severity = String(details.severity ?? "").toLowerCase();
  if (severity !== "high" && severity !== "critical") continue;

  const urls = advisoryUrls(details.via);
  if (severity === "high" && isAllowedHigh(packageName, urls)) {
    allowed.push({ packageName, urls });
    continue;
  }

  blocking.push({
    packageName,
    severity,
    urls,
  });
}

if (allowed.length > 0) {
  console.warn("[audit-gate] allowed high advisories (temporary allowlist):");
  for (const item of allowed) {
    console.warn(`- ${item.packageName}: ${item.urls.join(", ")}`);
  }
}

if (blocking.length > 0) {
  console.error("[audit-gate] blocking high/critical advisories detected:");
  for (const item of blocking) {
    const refs = item.urls.length > 0 ? item.urls.join(", ") : "no advisory URL metadata";
    console.error(`- ${item.packageName} [${item.severity}]: ${refs}`);
  }
  process.exit(1);
}

console.log("[audit-gate] pass: no blocking high/critical advisories.");
