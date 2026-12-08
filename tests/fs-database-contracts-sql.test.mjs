import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { replayMigrationChain } from "../scripts/lib/migration-chain-replay.mjs";
import { businessDayOffset, businessShift, financialYearOf } from "../lib/utils/business-date.ts";
import { masterChange, masterWorklist } from "../lib/database/master-contracts.ts";
import { readContract } from "../lib/database/contract-result.ts";
import { workflowStates, quickTransitions } from "../types/workflow.generated.ts";

test("business date, shift day and financial year span India midnight and April 1", () => {
  const midnight = new Date("2026-03-31T18:30:00Z");
  assert.equal(businessDayOffset(0, midnight), "2026-04-01");
  assert.equal(businessDayOffset(-1, midnight), "2026-03-31");
  assert.equal(businessDayOffset(15, midnight), "2026-04-16");
  assert.deepEqual(businessShift(midnight), { code: "C", shiftDate: "2026-03-31" });
  assert.equal(financialYearOf(businessDayOffset(0, midnight)).label, "2026-27");
  assert.throws(() => financialYearOf("2026-02-30"), /valid calendar date/);
  assert.deepEqual(quickTransitions.quote.expired, []);
  assert.ok(workflowStates.dispatch.includes("delivered"));
});

test("invalid master values and malformed RPC responses are errors", () => {
  const id = "dc000000-0000-4000-8000-000000000021";
  assert.equal(masterChange.safeParse({ field: "section_weight_kg_per_m", master_id: id, value: "0", reason: "Test note" }).success, false);
  assert.equal(masterChange.safeParse({ field: "gst_number", master_id: id, value: "bad-id", reason: "Test note" }).success, false);
  assert.throws(() => readContract({ data: { items: [] }, error: null }, masterWorklist, "Worklist"), /invalid response/);
  assert.deepEqual(readContract({ data: { items: [], active: 0, incomplete: 0, total: 0 }, error: null }, masterWorklist, "Worklist"),
    { items: [], active: 0, incomplete: 0, total: 0 });
});

test("fresh migration replay enforces master reviews, historical references, workflow and payload contracts", { timeout: 120_000 }, async t => {
  const { db, failures } = await replayMigrationChain();
  try {
    assert.deepEqual(failures, []);
    await db.exec(readFileSync(new URL("../sql/database-contracts.sql", import.meta.url), "utf8"));
    const id = n => `dc000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
    const [company, company2, owner, reviewer, sales, outside, profile, profile2, die] = [1,2,3,4,5,6,10,11,12].map(id);
    const one = async (sql, params) => (await db.query(sql, params)).rows[0];
    async function actor(user) {
      await db.exec("reset role");
      await db.query("select set_config('request.jwt.claim.sub',$1,false)", [user ?? ""]);
      if (user) await db.exec("set role authenticated");
    }
    const review = (command, payload) => one("select public.fs_master_change_review($1,$2) as result", [command, payload]).then(row => row.result);
    await db.query("insert into public.companies(id,name) values ($1,'Governance A'),($2,'Governance B')", [company, company2]);
    for (const [person, tenant, role] of [[owner,company,"owner"],[reviewer,company,"admin"],[sales,company,"sales"],[outside,company2,"owner"]]) {
      await db.query("insert into auth.users(id,email) values ($1,$2)", [person,`${person}@example.com`]);
      await db.query("insert into public.app_users(id,company_id,email,full_name,role,is_active) values($1,$2,$3,$4,$4,true)",
        [person,tenant,`${person}@example.com`,role]);
    }
    await db.query(`insert into public.aluminium_profiles(id,company_id,profile_code,profile_name,section_weight_kg_per_m)
      values ($1,$2,'DATA-01','Sliding profile',1.84),($3,$4,'DATA-01','Outside tenant',1)`, [profile,company,profile2,company2]);
    await db.query("insert into public.dies(id,company_id,profile_id,die_number,ownership_type) values($1,$2,$3,'D-GOV','company_owned')",
      [die,company,profile]);

    await t.test("worklists are tenant- and role-scoped", async () => {
      await actor(owner);
      const { items } = (await one("select public.fs_master_data_health('aluminium_profiles','',1,false) as result")).result;
      assert.deepEqual(items.map(x => x.id), [profile]);
      await actor(sales);
      await assert.rejects(() => one("select public.fs_master_data_health('aluminium_profiles','',1,false)"), { code: "42501" });
      await assert.rejects(() => one("select public.get_fs_reference_health()"), { code: "42501" });
      await actor(outside);
      const other = await one("select public.fs_master_data_health('aluminium_profiles','',1,false) as result");
      assert.deepEqual(other.result.items.map(x => x.id), [profile2]);
    });
    await t.test("review requires a different actor and applies the proposed value atomically", async () => {
      await actor(owner);
      await assert.rejects(() => db.query("update public.aluminium_profiles set section_weight_kg_per_m=2 where id=$1", [profile]), { code: "42501" });
      const pending = await review("request", { master_id: profile, field: "section_weight_kg_per_m", value: 2.135, reason: "Approved drawing revision" });
      assert.equal(pending.status, "pending");
      await assert.rejects(() => review("approve", { id: pending.id }), { code: "42501" });
      await actor(outside);
      await assert.rejects(() => review("approve", { id: pending.id }), { code: "22023" });
      await actor(reviewer);
      assert.equal((await review("approve", { id: pending.id })).status, "approved");
      assert.equal((await review("approve", { id: pending.id })).status, "approved");
      assert.equal(Number((await one("select section_weight_kg_per_m from public.aluminium_profiles where id=$1", [profile])).section_weight_kg_per_m), 2.135);
      const history = await review("list", { page: 1 });
      assert.equal(history.items[0].reviewed_by, reviewer);
      assert.equal(history.items[0].previous_value, 1.84);
    });
    await t.test("duplicate profile code and mismatched die ancestry are rejected", async () => {
      await actor();
      await assert.rejects(() => db.query(`insert into public.aluminium_profiles(company_id,profile_code,profile_name,section_weight_kg_per_m)
        values($1,' data-01 ','Duplicate profile',1)`, [company]), { code: "23505" });
      await assert.rejects(() => db.query("update public.dies set profile_id=$1 where id=$2", [profile2,die]), { code: "23514" });
    });
    await t.test("reference health and audited transition contracts survive the migration", async () => {
      await actor(owner);
      const { result } = await one("select public.get_fs_reference_health() as result");
      assert.ok(result.length >= 17, "later FS work only adds reference checks");
      assert.ok(result.every(entry => entry.validated && entry.unresolved === 0));
      await actor();
      const transitions = await one(`select private.fs_workflow_can_transition('quote','expired','sent') as blocked,
        private.fs_workflow_can_transition('quote','expired','sent','extend_validity') as extension,
        private.fs_workflow_can_transition('dispatch','dispatched','delivered') as delivery`);
      assert.deepEqual(transitions, { blocked: false, extension: true, delivery: true });
      assert.equal((await one(`select count(*)::int as count from pg_trigger where tgname = 'audit_10_core_history'`)).count, 5);
      await assert.rejects(() => one("select private.fs_snapshot_v1('quote_revision','{}')"), { code: "23514" });
      await assert.rejects(() => one("select private.fs_snapshot_v1('issued_invoice','{\"schema_version\":2}')"), { code: "23514" });
      const snapshot = await one("select private.fs_snapshot_v1('quote_revision',$1) as result", [{ quote: { id: id(80) }, items: [{ id: id(81) }] }]);
      assert.equal(snapshot.result.schema_version, 1);
    });
  } finally {
    await db.close();
  }
});
