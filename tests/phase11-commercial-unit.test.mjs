import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  AUTHORITY_TYPE_KEYS, COMMERCIAL_CONTROL_READS, PROFIT_DIMENSIONS, commercialControlCommandSchema, metalRowSchema, percent, releaseActions,
} from "../lib/finance/commercial-control.ts";
import { AUTHORITY_TYPES, ENFORCED_AUTHORITY_TYPES, approverRolesFor } from "../lib/workflow/approval-authority.ts";

const id = "00000000-0000-4000-8000-000000001101";
const parse = (input) => commercialControlCommandSchema.safeParse(input);

test("P11 every authority type is enforced, with approvers who can reach each workflow", () => {
  assert.deepEqual([...ENFORCED_AUTHORITY_TYPES].sort(), Object.keys(AUTHORITY_TYPES).sort());
  assert.deepEqual([...AUTHORITY_TYPE_KEYS].sort(), Object.keys(AUTHORITY_TYPES).sort());
  assert.deepEqual([...approverRolesFor("payment")], ["owner", "admin", "accounts"]);
  assert.deepEqual([...approverRolesFor("concession")], ["owner", "admin", "quality"]);
  assert.deepEqual([...approverRolesFor("price_override")], ["owner", "admin"]);
  assert.ok(approverRolesFor("discount").includes("sales_manager"));
  const sql = readFileSync(new URL("../supabase/migrations/20261215500000_phase11_commercial_authority.sql", import.meta.url), "utf8");
  for (const type of ENFORCED_AUTHORITY_TYPES) assert.match(sql, new RegExp(`'${type}'`), `${type} is in the database list`);
});

test("P11 command schema: amounts, reasons and dimensions are validated; company never comes from the client", () => {
  assert.equal(parse({ command: "payment.request", expense_id: id, amount: "12500.50", reason: "Due as per PO" }).success, true);
  assert.equal(parse({ command: "payment.request", expense_id: id, amount: "0", reason: "Due as per PO" }).success, false);
  assert.equal(parse({ command: "payment.request", expense_id: id, amount: "100", reason: "Due" }).success, false);
  assert.equal(parse({ command: "payment.emergency", expense_id: id, amount: "100", reason: "Urgent payment" }).success, false, "emergency needs 20+ characters");
  assert.equal(parse({ command: "payment.reject", id }).success, false, "a rejection needs a reason");
  assert.equal(parse({ command: "payment.approve", id, note: "" }).success, true);
  assert.equal(parse({ command: "profit.by", dimension: "salesperson", from: "2026-10-01", to: "2026-12-14" }).success, true);
  assert.equal(parse({ command: "profit.by", dimension: "colour" }).success, false);
  assert.equal(parse({ command: "settings.save", approval_valid_days: 45, escalate_after_hours: 24, reason: "Policy" }).success, false);
  assert.equal(parse({ command: "metal.register", company_id: id }).success, false);
  assert.equal(PROFIT_DIMENSIONS.length, 12);
  assert.deepEqual([...COMMERCIAL_CONTROL_READS].sort(), ["coverage", "metal.register", "payment.candidates", "payment.list", "policy.history", "profit.by", "settings"]);
});

test("P11 release actions follow status, role and who raised it", () => {
  const row = { status: "requested", mine: false, emergency: false, reviewed_at: null, decided_by: null };
  assert.deepEqual(releaseActions(row, "admin", "A"), { approve: true, reject: true, cancel: true, review: false });
  assert.deepEqual(releaseActions({ ...row, mine: true }, "accounts", "A"), { approve: false, reject: false, cancel: true, review: false });
  assert.deepEqual(releaseActions({ ...row, status: "approved", emergency: true, decided_by: "Owner" }, "accounts", "Accounts"), { approve: false, reject: false, cancel: false, review: true });
  assert.deepEqual(releaseActions({ ...row, status: "approved", emergency: true, decided_by: "Owner" }, "owner", "Owner").review, false, "not the person who released it");
  assert.equal(percent(25, 100), "25.0 %"); assert.equal(percent(null, 100), "—"); assert.equal(percent(5, 0), "—");
});

test("P11 metal rows keep the four facts as separate fields", () => {
  const row = metalRowSchema.parse({ order_id: id, order_number: "SO-1", customer_name: "C", basis: "fixed", basis_recorded: true, open_kg: 600, uncovered_kg: 200,
    accepted: "quotation_accepted", accepted_at: null, advance_received: 50000, receipts_on_invoices: 0, reserved_billets: 0, billet_allocation: "pending",
    po_booked_kg: 0, external_booked_kg: 400, protected_kg: 400, protected_rate: 231, quoted_rate: 220, quoted_source: "NALCO", quoted_rate_date: "2026-12-01",
    alloy: "6063", reference_rate: 235, reference_source: "approved billet rate", reference_date: "2026-12-14", movement_per_kg: 15, exposure: 3000, notes: [] });
  assert.equal(row.exposure, 200 * 15);
  for (const key of ["accepted", "advance_received", "reserved_billets", "protected_kg"]) assert.ok(key in row);
});

test("P11 pages reach the database only through the server action and never send a company id", () => {
  for (const file of ["app/(dashboard)/vendors/payment-releases/page.tsx", "app/(dashboard)/settings/authority/coverage/page.tsx",
    "app/(dashboard)/insights/metal-exposure/register/page.tsx", "app/(dashboard)/insights/costing/profit/by/page.tsx", "components/modules/finance/commercial-control.tsx"]) {
    const source = readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
    assert.doesNotMatch(source, /commercial_control_command/, `${file} calls the action, not the RPC`);
    assert.doesNotMatch(source, /company_id/, file);
  }
  const action = readFileSync(new URL("../lib/actions/commercial-control.ts", import.meta.url), "utf8");
  assert.match(action, /commercialControlCommandSchema\.safeParse/);
  assert.match(action, /context\.dealerId/);
  assert.match(action, /This feature is not available yet/);
});
