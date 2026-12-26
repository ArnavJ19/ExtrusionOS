import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { validateCorePilotData } from "../scripts/lib/core-pilot-data.mjs";

const template = new URL("../docs/core-pilot/templates/synthetic-opening-data.json", import.meta.url);
const fixture = () => JSON.parse(readFileSync(template, "utf8"));
const paths = data => validateCorePilotData(data).issues.map(issue => issue.path);

test("all 20 opening-data groups pass with the synthetic representative line", () => {
  const result = validateCorePilotData(fixture());
  assert.deepEqual(result.issues, []);
  assert.equal(Object.keys(result.counts).length, 20);
});

test("missing groups, unsupported units and unsafe precision are rejected", () => {
  const data = fixture();
  delete data.approvedProcedures;
  data.openingStock[0].unit = "carton";
  data.openingStock[0].quantity = "1250.25001";
  data.receivables[0].originalInr = "1e3";
  assert.deepEqual(new Set(paths(data)), new Set(["approvedProcedures", "openingStock.0.unit", "openingStock.0.quantity", "receivables.0.originalInr"]));
});

test("case-insensitive entity, business and document line identities are unique", () => {
  const data = fixture();
  data.customers.push({ ...data.customers[0], id: "CUSTOMER-1", code: "syn-customer" });
  const order = data.openOrders[0];
  order.lines.push({ ...order.lines[0], id: "ORDER-LINE-1" });
  order.totalInr = "2714.00";
  assert.deepEqual(new Set(paths(data)), new Set(["customers.1.id", "customers.1.code", "openOrders.0.lines.1.id"]));
});

test("physical custody is counted once and company stock cannot use a foreign owner", () => {
  const data = fixture();
  data.openingStock[0].ownerId = "OTHER-COMPANY";
  data.wip[0].custodyRef = data.openingStock[0].custodyRef.toLowerCase();
  assert.deepEqual(new Set(paths(data)), new Set(["openingStock.0.ownerId", "wip.0.custodyRef"]));
});

test("alloy, order, supplier and reviewer references resolve to the correct groups", () => {
  const data = fixture();
  data.profiles[0].alloyId = "missing-alloy";
  data.openingStock[0].profileId = "profile-1";
  data.wip[0].orderId = "po-1";
  data.advances[1].partyId = "customer-1";
  data.approvalLimits[0].checkerId = "unknown-staff";
  assert.deepEqual(new Set(paths(data)), new Set([
    "profiles.0.alloyId", "openingStock.0.alloyId", "wip.0.orderId", "advances.1.partyId", "approvalLimits.0.checkerId",
  ]));
});

test("remaining quantity, whole count and measured weight are reconciled", () => {
  const data = fixture();
  data.purchaseOrders[0].lines[0].unit = "piece";
  data.purchaseOrders[0].lines[0].remainingQuantity = "5.001";
  data.openingStock[0].quantity = "1250.249";
  assert.deepEqual(new Set(paths(data)), new Set(["openingStock.0.quantity", "purchaseOrders.0.lines.0.remainingQuantity", "purchaseOrders.0.lines.0.quantity"]));
});

test("paise arithmetic detects tax differences and opening balances cannot be over-applied", () => {
  const data = fixture();
  data.openOrders[0].totalInr = "1357.01";
  data.receivables[0].postedInr = "501.00";
  data.advances[0].appliedInr = "80.00";
  data.openingControls.payablesInr = "700.49";
  assert.deepEqual(new Set(paths(data)), new Set(["openOrders.0.totalInr", "receivables.0.outstandingInr", "advances.0.outstandingInr", "openingControls.payablesInr"]));
});

test("offset-aware cutoff holds late evidence and expired calibration", () => {
  const data = fixture();
  data.openingStock[0].measuredAt = "2026-12-20T00:30:00Z";
  data.calibrationRecords[0].expiresAt = "2026-12-20T00:30:00Z";
  data.approvedProcedures[0].approvedAt = "2026-12-20T00:30:01Z";
  data.priceLists[0].effectiveFrom = "2026-12-21";
  assert.deepEqual(new Set(paths(data)), new Set(["priceLists.0.effectiveFrom", "calibrationRecords.0.expiresAt", "approvedProcedures.0.approvedAt"]));
  data.openingStock[0].measuredAt = "2026-12-20T00:29:59";
  assert.deepEqual(paths(data), ["openingStock.0.measuredAt"]);
});

test("same-person approvals and invalid authority ranges are rejected", () => {
  const data = fixture();
  data.approvalLimits[0].checkerId = "STAFF-1";
  data.approvalLimits[0].minimumInr = "15000.01";
  assert.deepEqual(paths(data), ["approvalLimits.0.checkerId", "approvalLimits.0.maximumInr"]);
});

test("opening data CLI succeeds on validated data and fails on an invalid JSON source", () => {
  const cli = fileURLToPath(new URL("../scripts/validate-core-pilot-data.mjs", import.meta.url));
  const valid = spawnSync(process.execPath, [cli, fileURLToPath(template)], { encoding: "utf8" });
  const invalid = spawnSync(process.execPath, [cli, cli], { encoding: "utf8" });
  assert.equal(valid.status, 0, valid.stderr);
  assert.match(valid.stdout, /20 record groups/);
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /could not be read as JSON/);
});
