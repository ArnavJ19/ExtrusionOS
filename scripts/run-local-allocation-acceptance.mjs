import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import { assertLocalAcceptanceTarget, holdLocalLock, localAcceptanceProject, localRows,
  raceLocalRequests, sqlLiteral as literal } from "./lib/local-acceptance-db.mjs";

assert.equal(process.argv.length, 5, "Usage: run-local-allocation-acceptance.mjs status.private.json fixtures.private.json results.json");
assertLocalAcceptanceTarget();
const connection = JSON.parse(readFileSync(process.argv[2], "utf8"));
const fixtures = JSON.parse(readFileSync(process.argv[3], "utf8"));
assert.equal(connection.API_URL, "http://127.0.0.1:55431");
assert.equal(fixtures.project, localAcceptanceProject);
const report = { project: localAcceptanceProject, evidence: "real Auth/REST allocation and production linkage; independent PostgreSQL sessions", checks: [] };
const run = { id: randomUUID(), status: "running", orders: [] };
(fixtures.allocationAcceptanceRuns ??= []).push(run);
run.diameter = 8 + (fixtures.allocationAcceptanceRuns.length - 1) * 0.25;
const save = () => {
  writeFileSync(process.argv[3], JSON.stringify(fixtures, null, 2) + "\n");
  writeFileSync(process.argv[4], JSON.stringify(report, null, 2) + "\n");
};
const check = (result, label) => { if (result.error) throw new Error(`${label}: ${result.error.message}`); return result.data; };
async function verify(name, issues, callback) {
  const entry = { name, issues, status: "running" };
  try { await callback(entry); entry.status = "passed"; }
  catch (error) { entry.status = "failed"; entry.message = error.message; throw error; }
  finally { report.checks.push(entry); save(); }
}
const clients = new Map();
async function client(key) {
  if (!clients.has(key)) {
    const value = createClient(connection.API_URL, connection.ANON_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
    const user = fixtures.users[key];
    check(await value.auth.signInWithPassword({ email: user.email, password: user.password }), `Sign in ${key}`);
    clients.set(key, value);
  }
  return clients.get(key);
}
const owner = await client("owner_a"), admin = await client("admin_a"), sales = await client("sales_a");
const company = fixtures.companies.A;
const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());
const billets = () => localRows(`select id,company_id,order_id,allocation_requirement_id,production_job_id,status,alloy,temper,weight_kg
  from public.foundry_billets where outsourced_batch_id=${literal(run.batchId)} order by billet_number`);
const requirements = () => localRows(`select id,order_id,billets_required,billets_allocated,billets_short,status
  from public.order_billet_requirements where profile_id=${literal(run.profileId)} order by order_id`);
const allocate = (who, billet, order) => who.rpc("allocate_billet_to_order", { p_billet_id: billet, p_order_id: order });
const reallocate = (who, billet, order) => who.rpc("reallocate_billet_to_order", { p_billet_id: billet, p_order_id: order });
function assertCounters() {
  for (const req of requirements()) {
    const links = billets().filter((row) => row.order_id === req.order_id && row.allocation_requirement_id === req.id
      && ["allocated", "issued", "consumed"].includes(row.status));
    assert.equal(req.billets_allocated, Math.min(links.length, req.billets_required));
    assert.equal(req.billets_short, Math.max(req.billets_required - links.length, 0));
    const order = localRows(`select billets_allocated,billets_short from public.orders where id=${literal(req.order_id)}`)[0];
    assert.equal(order.billets_allocated, req.billets_allocated);
    assert.equal(order.billets_short, req.billets_short);
  }
}
try {
  await verify("create distinct material, real source receipt and approved production resources", ["R21", "R22", "R25", "A00"], async () => {
    const [profile] = check(await owner.rpc("create_catalog_records", { p_request: randomUUID(), p_kind: "profile", p_rows: [{
      profile_code: `ACC-ALLOCATION-${run.id}`, profile_name: "[ACCEPTANCE] 6061 T6 allocation source",
      application_category: "other", section_weight_kg_per_m: 1, alloy: "6061", temper: "T6",
      billet_diameter_required_inch: run.diameter,
    }] }), "Create material profile");
    run.profileId = profile.id;
    run.machineId = check(await owner.from("machines").insert({ company_id: company, machine_name: `[ACCEPTANCE] Press ${run.id}`,
      machine_type: "extrusion_press", status: "active", is_active: true }).select("id").single(), "Create press").id;
    run.dieId = check(await owner.from("dies").insert({ company_id: company, profile_id: run.profileId, die_number: `ACC-${run.id}`,
      die_status: "approved", billet_diameter_required_inch: run.diameter, drawing_approval_status: "approved" }).select("id").single(), "Create approved die").id;
    run.batchId = check(await owner.from("outsourced_billet_batches").insert({ company_id: company, received_date: today,
      alloy: " 6061 ", temper: " t6 ", billet_count: 10, billet_diameter_inch: run.diameter, billet_diameter_mm: run.diameter * 25.4,
      billet_length_mm: 5800, weight_kg: 4000, status: "received", base_amount: 0, total_price: 0,
      notes: "[ACCEPTANCE] Synthetic measured receipt, not physical inventory evidence" }).select("id").single(), "Receive synthetic billets").id;
    assert.equal(billets().length, 10);
    assert.ok(billets().every((row) => row.status === "cast" && row.order_id === null && Number(row.weight_kg) === 400));
  });
  await verify("priced sales orders retain exact source lines without invoking factory allocation", ["R08", "R22", "R25"], async () => {
    for (let index = 0; index < 3; index++) {
      const order = check(await sales.rpc("create_direct_order_atomic", { p_order: { customer_id: fixtures.masters.customerA,
        order_date: today, priority: "normal", notes: `[ACCEPTANCE] Allocation target ${run.id} ${index}` },
        p_items: [{ profile_id: run.profileId, quantity_pieces: 200, length_per_piece_m: 6, expected_section_weight_kg_per_m: 1,
          net_rate: 250, gst_percent: 18, hsn_code: "760421", finishing_type: "powder_coating" }], p_idempotency_key: randomUUID() }), "Create allocation order");
      run.orders.push(order); save();
    }
    assert.equal(requirements().length, 3);
    assert.ok(requirements().every((req) => req.billets_required > 1 && req.billets_allocated === 0));
    assert.ok(billets().every((row) => row.status === "cast" && row.order_id === null));
    assertCounters();
  });
  await verify("two independent allocators cannot give one billet to two orders", ["R22", "A00"], async (entry) => {
    const billet = billets()[0].id;
    const results = await raceLocalRequests(entry, "lock table public.foundry_billets in access exclusive mode", "allocate_billet_to_order", [
      () => allocate(owner, billet, run.orders[0]), () => allocate(admin, billet, run.orders[1]),
    ]);
    assert.equal(results.filter((result) => !result.error).length, 1);
    assert.ok(results.find((result) => result.error));
    const row = billets()[0];
    assert.equal(row.status, "allocated");
    assert.ok(run.orders.slice(0, 2).includes(row.order_id));
    assert.equal(billets().filter((item) => item.order_id !== null).length, 1);
    assertCounters();
  });
  await verify("reallocation retains the billet and updates both orders from actual links", ["R21", "R22"], async () => {
    const row = billets()[0], oldOrder = row.order_id, target = run.orders.find((id) => id !== oldOrder);
    check(await reallocate(owner, row.id, target), "Reallocate billet");
    const changed = billets()[0];
    assert.equal(changed.order_id, target);
    assert.notEqual(changed.allocation_requirement_id, row.allocation_requirement_id);
    assert.equal(changed.weight_kg, row.weight_kg);
    assert.equal(requirements().find((req) => req.order_id === oldOrder).billets_allocated, 0);
    run.productionOrderId = target;
    assertCounters();
  });
  await verify("a contended manual allocation fails promptly without changing any billet or counter", ["R22", "A00"], async () => {
    const before = { billets: billets(), requirements: requirements() };
    const release = await holdLocalLock(`select id from public.orders where id=${literal(run.productionOrderId)} for update`);
    try {
      const result = await allocate(owner, billets()[1].id, run.productionOrderId);
      assert.equal(result.error?.code, "55P03");
    } finally { await release(); }
    assert.deepEqual({ billets: billets(), requirements: requirements() }, before);
  });
  for (const key of ["sales_a", "accounts_a", "viewer_a", "dealer_admin_a1", "owner_b", "suspended_a"]) {
    await verify(`${key}: manual allocation cannot cross the company or operator boundary`, ["R22", "R24", "A00"], async () => {
      const before = { billets: billets(), requirements: requirements() };
      const result = await allocate(await client(key), billets()[1].id, run.productionOrderId);
      assert.ok(result.error, "Out-of-scope allocation must reject.");
      assert.deepEqual({ billets: billets(), requirements: requirements() }, before);
    });
  }
  await verify("normalized source receipt fills a compatible requirement and counters reconcile", ["R22", "R25"], async () => {
    while (requirements().find((req) => req.order_id === run.productionOrderId).billets_short > 0) {
      const next = billets().find((row) => row.status === "cast" && !row.order_id);
      assert.ok(next, "Synthetic receipt must cover the target requirement.");
      check(await allocate(owner, next.id, run.productionOrderId), "Complete target allocation");
    }
    assert.equal(requirements().find((req) => req.order_id === run.productionOrderId).status, "complete");
    assertCounters();
  });
  await verify("production issuance accepts the same normalized compatible material as allocation", ["R22", "R25", "R15"], async () => {
    const line = localRows(`select id from public.order_items where order_id=${literal(run.productionOrderId)}`)[0];
    const selected = billets().filter((row) => row.order_id === run.productionOrderId && row.status === "allocated").map((row) => row.id);
    run.orderLineId = line.id;
    const result = await owner.rpc("save_production_job_atomic", { p_job_id: null, p_job: { order_id: run.productionOrderId,
      profile_id: run.profileId, source_line_id: line.id, die_id: run.dieId, machine_id: run.machineId,
      planned_quantity_kg: 1200, planned_meters: 1200, pieces: 200, length_per_piece_m: 6,
      extrusion_efficiency_percent: 75, planned_date: today, status: "planned" }, p_billet_ids: selected });
    run.jobId = check(result, "Issue compatible allocated billets");
    assert.ok(billets().filter((row) => row.order_id === run.productionOrderId).every((row) => row.status === "issued" && row.production_job_id === run.jobId));
    assertCounters();
  });
  run.status = "passed_through_production_issuance";
  report.status = "passed";
} catch (error) {
  run.status = "failed";
  report.status = "failed";
  report.message = error.message;
  process.exitCode = 1;
} finally {
  save();
  console.log(JSON.stringify({ status: report.status, passed: report.checks.filter((row) => row.status === "passed").length,
    failed: report.checks.filter((row) => row.status === "failed"), full_acceptance: false }, null, 2));
}
