import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import { assertLocalAcceptanceTarget, localAcceptanceProject, localRows, sqlLiteral as literal } from "./lib/local-acceptance-db.mjs";

assert.equal(process.argv.length, 5, "Usage: run-local-authorization-acceptance.mjs status.private.json fixtures.private.json results.json");
assertLocalAcceptanceTarget();
const connection = JSON.parse(readFileSync(process.argv[2], "utf8"));
const fixtures = JSON.parse(readFileSync(process.argv[3], "utf8"));
assert.equal(connection.API_URL, "http://127.0.0.1:55431");
assert.equal(fixtures.project, localAcceptanceProject);
assert.equal(fixtures.status, "seeded");
const report = { project: localAcceptanceProject, evidence: "real local Auth JWT, REST, RLS and Storage", checks: [], pending: [] };
const clients = new Map();
const check = (result, label) => { if (result.error) throw new Error(`${label}: ${result.error.message}`); return result.data; };
async function verify(name, issues, run) {
  try { await run(); report.checks.push({ name, issues, status: "passed" }); }
  catch (error) { report.checks.push({ name, issues, status: "failed", message: error.message }); }
  writeFileSync(process.argv[4], JSON.stringify(report, null, 2) + "\n");
}
const newClient = () => createClient(connection.API_URL, connection.ANON_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
for (const [key, user] of Object.entries(fixtures.users)) {
  await verify(`${key}: real Auth sign-in and user verification`, ["A00"], async () => {
    const client = newClient();
    const signedIn = check(await client.auth.signInWithPassword({ email: user.email, password: user.password }), "Auth sign-in");
    assert.equal(signedIn.user.id, user.id);
    const claims = JSON.parse(Buffer.from(signedIn.session.access_token.split(".")[1], "base64url").toString());
    assert.equal(claims.sub, user.id);
    assert.equal(claims.role, "authenticated");
    assert.equal(check(await client.auth.getUser(), "Auth user lookup").user.id, user.id);
    clients.set(key, client);
  });
}
const owner = clients.get("owner_a");
assert.ok(owner, "Owner sign-in must succeed before business acceptance.");
const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());
const directArgs = (company = "A", overrides = {}) => ({
  p_order: { customer_id: fixtures.masters[`customer${company}`], order_date: today, priority: "normal", notes: "[ACCEPTANCE] Synthetic direct order", ...overrides },
  p_items: [{ profile_id: fixtures.masters[`profile${company}`], quantity_pieces: 200, length_per_piece_m: 6,
    expected_section_weight_kg_per_m: 1, net_rate: 250, gst_percent: 18, hsn_code: "760421", finishing_type: "mill_finish" }],
  p_idempotency_key: randomUUID(),
});
let orderA, orderB;
await verify("owner creates a priced direct order using its real JWT", ["R08", "A00"], async () => {
  const args = directArgs();
  orderA = check(await owner.rpc("create_direct_order_atomic", args), "Create direct order");
  assert.equal(check(await owner.rpc("create_direct_order_atomic", args), "Exact direct-order retry"), orderA);
  const actual = localRows(`select company_id,manufacturing_weight_kg,order_value from public.orders where id=${literal(orderA)}`)[0];
  assert.equal(actual.company_id, fixtures.companies.A);
  assert.equal(Number(actual.manufacturing_weight_kg), 1200);
  assert.equal(Number(actual.order_value), 354000);
});
await verify("second company creates its own priced order", ["R08", "A00"], async () => {
  orderB = check(await clients.get("owner_b").rpc("create_direct_order_atomic", directArgs("B")), "Create second-company order");
});
const commercial = new Set(["owner", "admin", "sales_manager", "sales", "accounts"]);
const reservationReaders = new Set(["owner", "admin", "production_manager", "production", "factory_manager", "inventory_manager", "dispatch_manager", "dispatch"]);
for (const [key, user] of Object.entries(fixtures.users)) {
  const client = clients.get(key);
  if (!client) continue;
  await verify(`${key}: customer REST reads cannot cross company`, ["A00", "A01"], async () => {
    const rows = check(await client.from("customers").select("id,company_id"), "Customer read");
    assert.ok(rows.every((row) => row.company_id === user.companyId));
    if (!user.active) assert.equal(rows.length, 0);
    const foreign = user.companyKey === "A" ? fixtures.masters.customerB : fixtures.masters.customerA;
    assert.deepEqual(check(await client.from("customers").select("id").eq("id", foreign), "Foreign customer lookup"), []);
  });
  await verify(`${key}: authorized order projection enforces tenant and commercial masks`, ["A00", "A04"], async () => {
    assert.ok(orderA && orderB, "Both real priced-order fixtures are required.");
    const rows = check(await client.from("orders_authorized").select("id,company_id,order_value"), "Authorized order read");
    assert.ok(rows.every((row) => row.company_id === user.companyId));
    if (!user.active) assert.equal(rows.length, 0);
    if (user.active && !commercial.has(user.role)) assert.ok(rows.every((row) => row.order_value === null));
    if (key === "owner_a") assert.equal(Number(rows.find((row) => row.id === orderA)?.order_value), 354000);
    const raw = await client.from("orders").select("id,order_value");
    assert.equal(raw.error?.code, "42501", "Raw commercial-column access must stay denied, including for finance roles.");
  });
  await verify(`${key}: reservation reader enforces the operational role cohort`, ["R05", "R09", "A00"], async () => {
    const result = await client.rpc("get_profile_stock_reservation_ledger_page", {});
    if (user.active && reservationReaders.has(user.role)) {
      const data = check(result, "Reservation ledger");
      const expected = localRows(`select id from public.profile_stock_reservations where company_id=${literal(user.companyId)}`);
      const expectedIds = new Set(expected.map((row) => row.id));
      assert.equal(data.total_count, expected.length);
      assert.equal(data.page_size, 10);
      assert.equal(data.integrity_ok, true);
      assert.ok(data.rows.every((row) => expectedIds.has(row.id)));
    } else {
      assert.equal(result.error?.code, "42501", "Forbidden and suspended users must be rejected before reading a ledger.");
    }
  });
}
await verify("forged direct-order company is rejected before writing any order", ["R08", "A00"], async () => {
  const before = localRows("select count(*)::int as count from public.orders")[0].count;
  const result = await owner.rpc("create_direct_order_atomic", directArgs("A", { company_id: fixtures.companies.B }));
  assert.equal(result.error?.code, "22023");
  assert.match(result.error.message, /priced profile lines only/);
  assert.equal(localRows("select count(*)::int as count from public.orders")[0].count, before);
});
await verify("foreign direct-order customer rejects without a partial order", ["R08", "A00"], async () => {
  const before = localRows("select count(*)::int as count from public.orders")[0].count;
  const result = await owner.rpc("create_direct_order_atomic", directArgs("A", { customer_id: fixtures.masters.customerB }));
  assert.ok(result.error);
  assert.match(result.error.message, /customer/i);
  assert.equal(localRows("select count(*)::int as count from public.orders")[0].count, before);
});
const objectPath = `${fixtures.companies.A}/acceptance/${randomUUID()}.txt`;
const originalBytes = new TextEncoder().encode("Synthetic local acceptance drawing, revision one.");
await verify("owner uploads, downloads and replaces its company-scoped Storage object", ["A00"], async () => {
  check(await owner.storage.from("technical-drawings").upload(objectPath, originalBytes, { contentType: "text/plain" }), "Storage upload");
  assert.equal(await check(await owner.storage.from("technical-drawings").download(objectPath), "Storage download").text(), new TextDecoder().decode(originalBytes));
  check(await owner.storage.from("technical-drawings").upload(objectPath, originalBytes, { contentType: "text/plain", upsert: true }), "Storage upsert");
});
await verify("viewer reads the company drawing while another company and anonymous clients cannot", ["A00"], async () => {
  assert.equal(await check(await clients.get("viewer_a").storage.from("technical-drawings").download(objectPath), "Viewer download").text(), new TextDecoder().decode(originalBytes));
  assert.ok((await clients.get("owner_b").storage.from("technical-drawings").download(objectPath)).error);
  assert.ok((await newClient().storage.from("technical-drawings").download(objectPath)).error);
});
await verify("sales cannot overwrite or delete the drawing and a foreign upload cannot create it", ["A00"], async () => {
  assert.ok((await clients.get("sales_a").storage.from("technical-drawings").upload(objectPath, new TextEncoder().encode("forbidden"), { upsert: true })).error);
  await clients.get("viewer_a").storage.from("technical-drawings").remove([objectPath]);
  assert.equal(await check(await owner.storage.from("technical-drawings").download(objectPath), "Retained drawing").text(), new TextDecoder().decode(originalBytes));
  assert.ok((await clients.get("owner_b").storage.from("technical-drawings").upload(`${fixtures.companies.A}/acceptance/${randomUUID()}.txt`, originalBytes)).error);
});
await verify("owner removes only its disposable Storage fixture", ["A00"], async () => {
  check(await owner.storage.from("technical-drawings").remove([objectPath]), "Storage cleanup");
  assert.ok((await owner.storage.from("technical-drawings").download(objectPath)).error);
});
report.status = report.checks.some((item) => item.status === "failed") ? "failed" : "passed";
report.pending = ["Full historical migration lineage", "Complete workflow and independent-session tests", "Hosted deployment and operator/physical acceptance"];
writeFileSync(process.argv[4], JSON.stringify(report, null, 2) + "\n");
console.log(JSON.stringify({ status: report.status, passed: report.checks.filter((item) => item.status === "passed").length,
  failed: report.checks.filter((item) => item.status === "failed"), full_acceptance: false }, null, 2));
if (report.status !== "passed") process.exitCode = 1;
