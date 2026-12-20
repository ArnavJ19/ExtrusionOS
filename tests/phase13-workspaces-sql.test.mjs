import assert from "node:assert/strict";
import test from "node:test";
import { createBatch4Fixture, ids as i } from "../scripts/lib/fs-batch4-fixture.mjs";
import { WORKSPACES, attentionSchema, assignmentsSchema, controlTowerSchema, mineSchema } from "../lib/workspaces/catalog.ts";

// Phase 13 (migration 20261215700000): role workspaces with one attention read, owner/admin workspace assignment, and the
// management control tower with explicit metric states. Synthetic data only.
let f;
test.before(async () => { f = await createBatch4Fixture(); });
test.after(async () => { await f?.close(); });
test.beforeEach(async () => { await f.start(); });
test.afterEach(async () => { await f.rollback(); });

const ws = (command, payload, actor = i.owner) => f.ap("workspace_command", command, payload ?? {}, actor);
const refused = (promise, pattern) => assert.rejects(promise, (e) => { assert.match(e.message, pattern); return true; });
const one = async (sql, params = []) => (await f.db.query(sql, params)).rows[0];

test("P13 §41: the default workspace follows the role; an owner or admin assignment overrides it, is audited and adds no permission", async () => {
  assert.equal(mineSchema.parse(await ws("mine", {}, i.owner)).default, "owner");
  assert.equal(mineSchema.parse(await ws("mine", {}, i.production)).default, "press_operator");
  assert.equal(mineSchema.parse(await ws("mine", {}, i.accounts)).default, "accounts");

  const before = await one("select count(*)::int n from audit_logs where action like 'workspace.%'");
  await ws("assign", { user_id: i.production, workspace: "foundry_operator", reason: "Runs the furnace on B shift" }, i.admin);
  const mine = mineSchema.parse(await ws("mine", {}, i.production));
  assert.deepEqual(mine.assigned, ["foundry_operator"]);
  assert.equal(mine.default, "foundry_operator");
  assert.equal((await one("select count(*)::int n from audit_logs where action like 'workspace.%'")).n, before.n + 1);

  await refused(ws("assign", { user_id: i.production, workspace: "accounts", reason: "Wrong workspace" }, i.owner), /role cannot open that workspace/);
  await refused(ws("assign", { user_id: i.production, workspace: "dealer", reason: "Portal only" }, i.owner), /Unknown staff workspace/);
  await refused(ws("assign", { user_id: i.production, workspace: "tool_room", reason: "Not allowed" }, i.factory), /not permitted/);
  await refused(ws("assign", { user_id: i.production, workspace: "tool_room", reason: "x" }, i.owner), /reason of 5 to 300/);
  await refused(ws("attention", { workspace: "accounts" }, i.production), /not open to your role/);

  const name = (await one("select full_name from app_users where id=$1", [i.production])).full_name;
  const list = assignmentsSchema.parse(await ws("assignments", { search: name }, i.owner));
  assert.ok(list.rows.some((r) => r.user_id === i.production && r.workspaces.includes("foundry_operator")));
  const all = assignmentsSchema.parse(await ws("assignments", {}, i.owner));
  assert.ok(all.rows.length <= 10 && all.total >= all.rows.length, "ten people per page, paged on the server");
  for (let page = 1; page <= Math.ceil(all.total / 10); page += 1) {
    const rows = assignmentsSchema.parse(await ws("assignments", { page }, i.owner)).rows;
    assert.ok(rows.every((r) => r.user_id !== i.foreign), "people of another company are never listed");
  }

  await ws("unassign", { user_id: i.production, workspace: "foundry_operator", reason: "Back on the press" }, i.owner);
  assert.equal(mineSchema.parse(await ws("mine", {}, i.production)).default, "press_operator");
  await refused(ws("unassign", { user_id: i.production, workspace: "foundry_operator", reason: "Already removed" }, i.owner), /not assigned/);
  // The table is never reachable directly.
  await refused(f.asUser("select * from workspace_assignments", [], i.owner), /permission denied/);
});

test("P13 §40: a workspace answers what is assigned, overdue, blocked, missing evidence and waiting for a decision, and names the next action", async () => {
  const empty = attentionSchema.parse(await ws("attention", { workspace: "press_operator" }, i.production));
  const task = f.next();
  await f.seed(`insert into tasks(id,company_id,task_type,title,status,priority,assigned_to,due_date) values($1,$2,'general','Record die change on Press 2','open','high',$3,current_date-2)`,
    [task, i.company, i.production]);
  const job = await f.job({ kg: 400, input: null });
  await f.seed(`update production_jobs set input_billet_weight=null where id=$1`, [job]);
  const held = await f.job({ kg: 300, status: "in_progress" });
  await f.seed(`insert into production_job_holds(id,company_id,production_job_id,reason,note,material_condition,resume_condition,responsible_user_id,responsible_name,previous_status,issued_billet_count,issued_billet_kg,status,held_by,held_by_name)
    values($1,$2,$3,'die_problem','','Material on rack','Die corrected',$4,'Fixture','in_progress',4,200,'active',$4,'Fixture')`, [f.next(), i.company, held, i.productionManager]);

  const a = attentionSchema.parse(await ws("attention", { workspace: "press_operator" }, i.production));
  assert.equal(a.assigned.count, empty.assigned.count + 1);
  assert.equal(a.overdue.count, empty.overdue.count + 1);
  assert.equal(a.next_action?.href, `/tasks/${task}`, "an overdue task is the next action");
  assert.ok(a.blocked.count >= empty.blocked.count + 1 && a.blocked.items.some((x) => x.href === `/production/${held}`));
  assert.ok(a.evidence.count >= empty.evidence.count + 1 && a.evidence.items.some((x) => x.href === `/production/${job}`));
  assert.equal(a.approvals.count, 0, "a press operator approves nothing");
  for (const s of ["attention", "assigned", "blocked", "overdue", "evidence", "approvals"]) assert.equal(a[s].state, "ok");

  // Every staff workspace reads all six sections without a source failing (a failure would show as unavailable, never as zero).
  for (const w of WORKSPACES.filter((x) => x.surface === "app")) {
    const read = attentionSchema.parse(await ws("attention", { workspace: w.key }, i.owner));
    for (const s of ["attention", "assigned", "blocked", "overdue", "evidence", "approvals"]) assert.equal(read[s].state, "ok", `${w.key}.${s}`);
  }

  // The owner's decisions waiting include a quotation in internal review.
  const ownerBefore = attentionSchema.parse(await ws("attention", { workspace: "owner" }, i.owner)).approvals.count;
  await f.reviewQuote({ total: 50000 });
  assert.equal(attentionSchema.parse(await ws("attention", { workspace: "owner" }, i.owner)).approvals.count, ownerBefore + 1);

  // Another person's task is not "assigned to me"; another company's work is never counted.
  const other = attentionSchema.parse(await ws("attention", { workspace: "press_operator" }, i.productionManager));
  assert.ok(other.assigned.items.every((x) => x.href !== `/tasks/${task}`));
  await refused(ws("attention", { workspace: "press_operator" }, i.foreign), /not permitted|not open/).catch(async () => {
    const foreign = attentionSchema.parse(await ws("attention", { workspace: "press_operator" }, i.foreign));
    assert.ok(foreign.assigned.items.every((x) => x.href !== `/tasks/${task}`));
  });
});

test("P13 §42: the control tower returns 19 drillable metrics in explicit states; money is restricted outside finance roles; zero is not missing", async () => {
  const owner = controlTowerSchema.parse(await ws("control_tower", {}, i.owner));
  assert.equal(owner.metrics.length, 19);
  assert.equal(new Set(owner.metrics.map((m) => m.key)).size, 19);
  for (const m of owner.metrics) {
    assert.ok(m.href.startsWith("/"), `${m.key} is drillable`);
    if (m.state === "measured") assert.ok(m.value !== null && m.value !== 0, `${m.key}: measured has a non-zero value`);
    if (m.state === "zero") assert.equal(m.value, 0);
    if (["missing", "unavailable", "restricted"].includes(m.state)) assert.equal(m.value, null, `${m.key}: no figure without a measurement`);
  }
  const byKey = Object.fromEntries(owner.metrics.map((m) => [m.key, m]));
  // OEE cannot be measured until press run and stop capture exists: shown as unavailable, never as 0 %.
  assert.notEqual(byKey.oee.state, "zero");
  assert.equal(byKey.receivables.state === "restricted", false);

  // A pending load dated today moves dispatch readiness from measured zero to measured.
  const before = byKey.dispatch_readiness;
  const o = await f.order({ kg: 200 });
  await f.seed(`insert into dispatches(id,company_id,order_id,dispatch_number,dispatch_date,delivery_status,total_weight_kg,number_of_bundles) values($1,$2,$3,'DC-P13-1',current_date,'pending',200,1)`,
    [f.next(), i.company, o.order]);
  const after = controlTowerSchema.parse(await ws("control_tower", {}, i.owner)).metrics.find((m) => m.key === "dispatch_readiness");
  assert.equal(after.value, (before.value ?? 0) + 1);
  assert.equal(after.state, "measured");

  // No source fails silently. Since Phase 18 OEE is measured from press run segments; without them it is missing, not unavailable.
  assert.deepEqual(owner.metrics.filter((m) => m.state === "unavailable").map((m) => m.key), []);
  assert.equal(byKey.oee.state, "missing");

  // Live press status: one press running a job, one broken down, one idle.
  const [running, broken, idle] = [f.next(), f.next(), f.next()];
  for (const [id, name] of [[running, "Press A"], [broken, "Press B"], [idle, "Press C"]]) {
    await f.seed("insert into machines(id,company_id,machine_name,machine_type,is_active,status) values($1,$2,$3,'extrusion_press',true,'active')", [id, i.company, name]);
  }
  const live = await f.job({ kg: 250, status: "in_progress" });
  await f.seed("update production_jobs set machine_id=$1 where id=$2", [running, live]);
  await f.seed("insert into breakdown_logs(company_id,machine_id,machine_ref_id,machine_type,breakdown_date,start_time,issue_description,status) values($1,$3,$2,'extrusion_press',current_date,now()-interval '1 hour','Container liner cracked','open')", [i.company, broken, String(broken)]);
  const press = Object.fromEntries(controlTowerSchema.parse(await ws("control_tower", {}, i.owner)).metrics.map((m) => [m.key, m]));
  assert.equal(press.machine_status.state, "measured");
  assert.match(press.machine_status.detail, /1 broken down of \d+ active presses/);
  assert.ok(press.machine_status.value >= 1 && press.press_utilization.value > 0);

  // The factory manager sees operations, not money.
  const fm = controlTowerSchema.parse(await ws("control_tower", {}, i.factory));
  assert.equal(fm.restricted, true);
  for (const key of ["order_profitability", "metal_exposure", "receivables", "cash_flow"]) {
    const m = fm.metrics.find((x) => x.key === key);
    assert.equal(m.state, "restricted"); assert.equal(m.value, null);
  }
  await refused(ws("control_tower", {}, i.production), /not permitted/);
  await refused(ws("control_tower", {}, i.sales), /not permitted/);
});

test("P13 review fixes: shipment evidence is not proof of delivery; decisions count only what the person may approve", async () => {
  const dispatchManager = i.dispatchManager;
  const before = attentionSchema.parse(await ws("attention", { workspace: "dispatch" }, dispatchManager)).evidence.count;
  const o = await f.order({ kg: 200 });
  const dispatch = f.next();
  await f.seed(`insert into dispatches(id,company_id,order_id,dispatch_number,dispatch_date,delivery_status,total_weight_kg,number_of_bundles) values($1,$2,$3,'DC-P13-POD',current_date,'pending',200,1)`, [dispatch, i.company, o.order]);
  await f.seed("update dispatches set delivery_status='delivered', delivered_at=now(), proof_of_delivery_url=null where id=$1", [dispatch]);
  await f.seed("insert into shipment_evidence(company_id,dispatch_id,kind,storage_path,mime_type,uploaded_by) values($1,$2,'eway_bill',$3,'application/pdf',$4)",
    [i.company, dispatch, `${i.company}/${dispatch}/eway.pdf`, i.dispatchManager]);
  const after = attentionSchema.parse(await ws("attention", { workspace: "dispatch" }, dispatchManager));
  assert.equal(after.evidence.count, before + 1, "an e-way bill does not clear the missing proof of delivery");
  assert.ok(after.evidence.items.some((x) => x.href === `/dispatches/${dispatch}`));

  // A low-margin quotation needs the owner or admin (inbox default), so a sales manager is not shown it as their decision.
  const sm = attentionSchema.parse(await ws("attention", { workspace: "sales_manager" }, i.salesManager)).approvals.count;
  const own = attentionSchema.parse(await ws("attention", { workspace: "owner" }, i.owner)).approvals.count;
  await f.reviewQuote({ total: 30000, lowMargin: true });
  assert.equal(attentionSchema.parse(await ws("attention", { workspace: "sales_manager" }, i.salesManager)).approvals.count, sm);
  assert.equal(attentionSchema.parse(await ws("attention", { workspace: "owner" }, i.owner)).approvals.count, own + 1);
  await f.reviewQuote({ total: 30000 });
  assert.equal(attentionSchema.parse(await ws("attention", { workspace: "sales_manager" }, i.salesManager)).approvals.count, sm + 1);
});
