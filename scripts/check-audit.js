#!/usr/bin/env node
/**
 * Runs `npm audit` for the runtime dependencies and fails on high and critical advisories.
 *
 * Why not plain `npm audit --audit-level=high`: it has no way to accept a single advisory. As long
 * as an upstream package has no fix, every PR would be blocked, and lint and tests would not even
 * run. This script accepts exactly the advisories listed below, each only until its date. Every
 * other high or critical advisory still fails, and so does a listed one once its date has passed.
 *
 * Usage: node scripts/check-audit.js
 */

const { spawnSync } = require("node:child_process");

const BLOCKING_SEVERITIES = new Set(["high", "critical"]);

// cheerio 1.2.0 is the latest release and still pins the affected major versions. Forcing the fixed
// ones through `overrides` breaks its selector engine. All three are denial of service through
// crafted HTML; the module only parses pages of the library the user configured.
const CHEERIO_REASON = "cheerio 1.2.0 has no release with the fixed version yet";

// `until` is the last day (UTC) on which the exception applies. Remove entries once cheerio is fixed.
const EXCEPTIONS = [
  { id: "GHSA-42h4-gpjh-8xhf", package: "domutils", until: "2027-03-31", reason: CHEERIO_REASON },
  { id: "GHSA-67qx-9g9r-35qr", package: "domutils", until: "2027-03-31", reason: CHEERIO_REASON },
  { id: "GHSA-wp8c-jm64-5g84", package: "parse5", until: "2027-03-31", reason: CHEERIO_REASON },
];

/**
 * Sort the blocking advisories of an audit report into accepted and failing ones.
 *
 * Packages that are only affected through a dependency list that dependency's name (a string) in
 * `via`; the advisory itself is an object at the package it belongs to. Reading the objects is
 * therefore enough to see every advisory once.
 *
 * @param {object} report - Parsed output of `npm audit --json`
 * @param {object[]} exceptions - Accepted advisories
 * @param {string} today - Current date as YYYY-MM-DD
 * @returns {{accepted: object[], failing: object[], unused: object[]}} Sorted advisories
 */
function evaluateAudit(report, exceptions, today) {
  // A registry error also yields JSON, but without this field. It must not pass as "nothing found".
  if (!report?.vulnerabilities || typeof report.vulnerabilities !== "object") {
    throw new Error(`npm audit returned no report: ${report?.message ?? report?.error?.summary ?? "unknown error"}`);
  }

  const advisories = new Map();
  for (const vulnerability of Object.values(report.vulnerabilities)) {
    for (const via of vulnerability.via) {
      if (typeof via === "string" || !BLOCKING_SEVERITIES.has(via.severity)) continue;
      const id = via.url.split("/").pop();
      advisories.set(`${id} ${via.name}`, { id, package: via.name, title: via.title, severity: via.severity });
    }
  }

  const accepted = [];
  const failing = [];
  const used = new Set();
  for (const advisory of advisories.values()) {
    const exception = exceptions.find((entry) => entry.id === advisory.id && entry.package === advisory.package);
    if (exception) used.add(exception);
    if (exception && today <= exception.until) {
      accepted.push({ ...advisory, until: exception.until, reason: exception.reason });
    } else {
      failing.push({ ...advisory, expired: exception?.until });
    }
  }

  return { accepted, failing, unused: exceptions.filter((entry) => !used.has(entry)) };
}

function main() {
  // npm exits with 1 when it finds something, so the report decides, not the exit code.
  const result = spawnSync("npm", ["audit", "--omit=dev", "--json"], {
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  });
  if (result.error) throw result.error;

  const today = new Date().toISOString().slice(0, 10);
  const { accepted, failing, unused } = evaluateAudit(JSON.parse(result.stdout), EXCEPTIONS, today);

  for (const entry of accepted) {
    console.log(`accepted until ${entry.until}: ${entry.id} (${entry.package}) - ${entry.reason}`);
  }
  for (const entry of unused) {
    console.log(`no longer needed, please remove: ${entry.id} (${entry.package})`);
  }
  for (const entry of failing) {
    const expired = entry.expired ? ` (exception expired on ${entry.expired})` : "";
    console.error(`✖ ${entry.severity}: ${entry.id} (${entry.package}) ${entry.title}${expired}`);
  }

  if (failing.length > 0) process.exit(1);
  console.log("No blocking advisories in the runtime dependencies.");
}

if (require.main === module) main();

module.exports = { evaluateAudit };
