const assert = require("node:assert/strict");
const test = require("node:test");
const { evaluateAudit } = require("../scripts/check-audit");

const EXCEPTIONS = [{ id: "GHSA-aaaa", package: "domutils", until: "2027-03-31", reason: "no fix yet" }];

function advisory(id, name, severity) {
  return { name, severity, title: "x", url: `https://github.com/advisories/${id}` };
}

function report(...advisories) {
  const vulnerabilities = { cheerio: { via: ["domutils"] } };
  for (const entry of advisories) {
    vulnerabilities[entry.name] ??= { via: [] };
    vulnerabilities[entry.name].via.push(entry);
  }
  return { vulnerabilities };
}

function ids(entries) {
  return entries.map((entry) => entry.id);
}

test("check-audit accepts a listed advisory up to and including its date", () => {
  const result = evaluateAudit(report(advisory("GHSA-aaaa", "domutils", "high")), EXCEPTIONS, "2027-03-31");
  assert.deepEqual(ids(result.accepted), ["GHSA-aaaa"]);
  assert.deepEqual(result.failing, []);
});

test("check-audit fails on a listed advisory after its date", () => {
  const result = evaluateAudit(report(advisory("GHSA-aaaa", "domutils", "high")), EXCEPTIONS, "2027-04-01");
  assert.deepEqual(ids(result.failing), ["GHSA-aaaa"]);
  assert.equal(result.failing[0].expired, "2027-03-31");
});

test("check-audit fails on any other high or critical advisory", () => {
  const result = evaluateAudit(
    report(
      advisory("GHSA-aaaa", "domutils", "high"),
      advisory("GHSA-bbbb", "domutils", "high"),
      advisory("GHSA-aaaa", "other", "critical"),
      advisory("GHSA-cccc", "other", "moderate"),
    ),
    EXCEPTIONS,
    "2027-01-01",
  );
  assert.deepEqual(ids(result.accepted), ["GHSA-aaaa"]);
  assert.deepEqual(ids(result.failing), ["GHSA-bbbb", "GHSA-aaaa"]);
});

test("check-audit names exceptions that are no longer needed", () => {
  assert.deepEqual(ids(evaluateAudit(report(), EXCEPTIONS, "2027-01-01").unused), ["GHSA-aaaa"]);
});

test("check-audit does not treat a registry error as a clean report", () => {
  assert.throws(() => evaluateAudit({ message: "503" }, EXCEPTIONS, "2027-01-01"), /no report: 503/);
});
