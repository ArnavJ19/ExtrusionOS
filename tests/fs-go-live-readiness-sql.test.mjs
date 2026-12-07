import assert from "node:assert/strict";
import test from "node:test";
import { replayMigrationChain } from "../scripts/lib/migration-chain-replay.mjs";
import { goLiveReadinessSchema } from "../lib/go-live/readiness.ts";

const id = n => `f8800000-0000-4000-8000-${String(n).padStart(12, "0")}`;

test("the go-live snapshot and evidence enforce company, role and retry rules", async t => {
  const { db, failures } = await replayMigrationChain();
  try {
    assert.deepEqual(failures, []);
    const [company, otherCompany, owner, admin, salesperson, outside, profile, pending, alternate] = Array.from({ length: 9 }, (_, index) => id(index + 1));
    const one = async (sql, values) => (await db.query(sql, values)).rows[0];
    async function actor(user, role = "authenticated") {
      await db.exec("reset role");
      await db.query("select set_config('request.jwt.claim.sub',$1,false)", [user ?? ""]);
      if (role === "authenticated" && user) await db.exec("set role authenticated");
      if (role === "anon") await db.exec("set role anon");
    }
    const get = async () => goLiveReadinessSchema.parse((await one("select public.get_go_live_readiness() as snapshot")).snapshot);
    const record = async (request, previous = null, passed = true, check = "gst_sandbox", reference = "Sandbox ticket 007") => (
      await one("select public.record_go_live_evidence($1,$2,$3,$4,(now() at time zone 'Asia/Kolkata')::date,$5) as id", [request, previous, check, passed, reference])
    ).id;

    await db.query("insert into public.companies(id,name) values ($1,'Pilot A'),($2,'Pilot B')", [company, otherCompany]);
    for (const [person, tenant, role] of [[owner, company, "owner"], [admin, company, "admin"], [salesperson, company, "sales"], [outside, otherCompany, "owner"]]) {
      await db.query("insert into auth.users(id,email) values ($1,$2)", [person, `${person}@example.com`]);
      await db.query("insert into public.app_users(id,company_id,email,full_name,role,is_active) values ($1,$2,$3,$4,$4,true)", [person, tenant, `${person}@example.com`, role]);
    }
    await db.query(`insert into public.aluminium_profiles(id,company_id,profile_code,profile_name,section_weight_kg_per_m,alloy,drawing_url)
      values ($1,$2,'PILOT-01','Pilot profile',1.234,'6063','https://example.com/section.pdf'),
        ($3,$4,'PILOT-02','Foreign profile',2.1,'6082',null)`, [profile,company,id(10),otherCompany]);
    await db.query("insert into public.dies(company_id,profile_id,die_number) values ($1,$2,'D-PILOT')", [company, profile]);
    await db.query(`insert into public.customers(id,company_id,customer_name,gst_registration,payment_terms) values
      ($1,$2,'Local walk-in','unregistered','Advance'),($3,$2,'Second account','unregistered',null)`, [id(11),company,id(12)]);
    await db.query(`insert into public.machines(id,company_id,machine_name,machine_type,status)
      values ($1,$2,'Test press','extrusion_press','active')`, [id(13), company]);
    await db.query(`insert into public.factory_shift_capacities(company_id,machine_id,weekday,shift_name,starts_local,ends_local,capacity_kg,created_by)
      values ($1,$2,1,'A','06:00','14:00',1000,$3)`, [company,id(13),owner]);
    await db.query(`insert into public.cutover_plans(company_id,cutover_date,created_by) values($1,private.business_today(),$2)`, [company,owner]);
    await db.query(`insert into public.alloy_specifications(company_id,alloy,revision,source_reference,limits,status,created_by,approved_by,approved_at)
      values ($1,'6063',1,'Synthetic lab reference','{"Si":{"min":0.2,"max":0.6}}','approved',$2,$3,now())`, [company,owner,admin]);
    await db.query(`insert into public.roles (id,company_id,name,role_key)
      values ($1,$2,'Dispatch','dispatch') on conflict do nothing`, [id(14),company]);
    await db.query(`insert into public.invitations (id,company_id,email,full_name,role_id,token_hash,expires_at)
      values ($1,$2,'invited@example.com','Invited employee',(select id from public.roles where company_id=$2 and role_key='dispatch'),$3,now()+interval '1 day')`,
    [pending,company,"a".repeat(64)]);

    await t.test("real records are counted and missing inputs remain open", async () => {
      await actor(owner);
      const state = await get();
      assert.deepEqual(state.roles.sales, { active: 1, invited: 0 });
      assert.deepEqual(state.roles.dispatch, { active: 0, invited: 1 });
      assert.deepEqual(state.masters, {
        profiles: { total: 1, complete: 1 }, dies: { total: 1, complete: 1 }, alloys: { total: 1, complete: 1 },
        customers: { total: 2, complete: 1 }, presses: { total: 1, complete: 1 }
      });
      assert.equal(state.opening.signed, false);
      assert.deepEqual(state.evidence, []);
    });

    await t.test("unauthorised roles and other companies cannot see or write company evidence", async () => {
      await actor(null, "anon");
      await assert.rejects(() => one("select public.get_go_live_readiness()"), { code: "42501" });
      await actor(salesperson);
      await assert.rejects(() => one("select public.get_go_live_readiness()"), { code: "42501" });
      await assert.rejects(() => one("select public.record_go_live_evidence($1,null,'gst_sandbox',true,'2026-12-01','Ticket 7')", [id(15)]), { code: "42501" });
      await actor(owner);
      assert.equal(await record(id(15)), id(15));
      await actor(outside);
      const state = await get();
      assert.deepEqual(state.masters.profiles, { total: 1, complete: 0 });
      assert.equal(state.opening, null);
      assert.deepEqual(state.evidence, []);
      await assert.rejects(() => record(id(16), id(15)), { code: "40001" });
    });

    await t.test("a retry is idempotent and a different result requires current evidence", async () => {
      await actor(owner);
      assert.equal(await record(id(15)), id(15));
      await assert.rejects(() => record(id(15), null, false), { code: "22023" });
      await assert.rejects(() => record(alternate), { code: "40001" });
      await assert.rejects(() => record(id(18), null, true, "unknown_check"), { code: "22023" });
      await assert.rejects(() => one("select public.record_go_live_evidence($1,null,'backup_restore',true,'infinity','Restore receipt')", [id(19)]), { code: "22023" });

      await actor(admin);
      assert.equal(await record(alternate, id(15), false, "gst_sandbox", "GST response mismatch"), alternate);
      const [latest] = (await get()).evidence;
      assert.equal(latest.passed, false);
      assert.equal(latest.recorded_by, "admin");
      await assert.rejects(() => one("select * from private.go_live_evidence"), { code: "42501" });
      await actor();
      const row = await one("select count(*)::int as total from private.go_live_evidence where company_id=$1", [company]);
      assert.equal(row.total, 2);
      await assert.rejects(() => one("delete from private.go_live_evidence where company_id=$1", [company]), { code: "23514" });
    });
  } finally {
    await db.close();
  }
});
