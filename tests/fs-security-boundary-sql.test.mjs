// FS-01 and FS-43: the six defects of the November 2026 audit stay fixed, and every database command refuses people
// who should reach nothing. PA2-002, PA2-003 and PA2-004 are reproduced in audit-integrity-repairs.test.mjs, the
// role-change half of PA2-001 in fs-foundation-sql.test.mjs, and PA2-005 bucket by bucket in fs-storage-matrix.test.mjs.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createCashFixture, cIds as i, nid } from "../scripts/lib/autopilot-batch3-fixture.mjs";

// What a command may answer to someone without access: nothing, or a plain "you have no access here".
const HARMLESS = {
  ap_order_status: '{"state": "invalid"}', current_portal_user_owns: "false", current_user_has_permission: "false", is_owner_or_admin: "false",
  get_factory_die_recovery: null, get_order_overview: null, get_record_history: '{"rows": [], "has_more": false}',
  get_staff_session_profile: '{"role": null, "status": "no_staff", "company_id": null}', get_staff_session_status: "no_staff", get_stock_snapshot: null,
};
// The sign-in screen tells a former employee that their own account is closed.
const OWN_CLOSED_ACCOUNT = { get_staff_session_profile: `{"role": "owner", "status": "inactive", "company_id": "${i.company}"}`, get_staff_session_status: "inactive" };
// Shapes with zeros only: any other digit means a real figure escaped.
const ZERO_ONLY = ["get_factory_die_recovery", "get_order_overview", "get_stock_snapshot"];

test("FS-01/43 security boundary", { timeout: 300_000 }, async t => {
  const f = await createCashFixture();
  const people = { inactive: nid(98001), stranger: nid(98002) };
  try {
    await f.start();
    await f.seed("insert into auth.users(id,email) values($1,'gone@boundary.invalid'),($2,'stranger@boundary.invalid')", [people.inactive, people.stranger]);
    await f.seed("insert into app_users(id,company_id,full_name,email,role,is_active) values($1,$2,'Former owner','gone@boundary.invalid','owner',false)", [people.inactive, i.company]);

    await t.test("every command refuses a former employee, an unknown login and a request without a session", async () => {
      await f.db.exec(`create temp table boundary_probe(who text, fn text, state text, answer text) on commit drop;
        grant all on boundary_probe to authenticated;
        create function pg_temp.probe(p_who text, p_user text) returns void language plpgsql as $$
        declare r record; args text; answer text; begin
          perform set_config('request.jwt.claim.sub', p_user, true);
          for r in select p.proname, p.proargtypes from pg_proc p where pronamespace='public'::regnamespace and prokind='f'
            and prorettype<>'trigger'::regtype and has_function_privilege('authenticated',p.oid,'execute') loop
            select string_agg(case when a='jsonb'::regtype then '''{}''::jsonb' when a='text'::regtype then '''overview''::text'
              else 'null::'||format_type(a,null) end, ',' order by n) into args from unnest(r.proargtypes::oid[]) with ordinality x(a,n);
            begin
              execute format('select string_agg(x::text, '','') from public.%I(%s) x', r.proname, coalesce(args,'')) into answer;
              -- Undo whatever the call did, then keep its answer.
              raise exception using errcode='ZZ001', message=coalesce(nullif(answer,''),'<nothing>');
            exception when sqlstate 'ZZ001' then insert into boundary_probe values(p_who,r.proname,'answered',sqlerrm);
              when others then insert into boundary_probe values(p_who,r.proname,sqlstate,sqlerrm);
            end;
          end loop; end $$;`);
      for (const [who, id] of [["inactive", people.inactive], ["stranger", people.stranger], ["no session", ""]]) {
        await f.db.exec("set local role authenticated");
        await f.db.query("select pg_temp.probe($1,$2)", [who, id]);
        await f.db.exec("reset role");
      }
      const { rows } = await f.db.query("select * from boundary_probe");
      assert.ok(rows.length > 1400, `only ${rows.length} calls were made`);
      const refusals = new Set(["42501", "28000", "22023", "P0001", "23514"]);
      const leaks = rows.filter(row => row.state === "answered"
        ? !["<nothing>", "{}", "[]", "()"].includes(row.answer) && !(row.who === "inactive" && OWN_CLOSED_ACCOUNT[row.fn] === row.answer) && !(row.fn in HARMLESS && (ZERO_ONLY.includes(row.fn) ? !/[1-9]/.test(row.answer) : HARMLESS[row.fn] === row.answer))
        : !refusals.has(row.state));
      assert.deepEqual(leaks, []);
      assert.ok(rows.filter(row => row.state === "42501").length / rows.length > 0.85, "most commands should refuse for lack of access, not for bad input");
    });

    await t.test("a visitor without a login can run only the public link and instrument commands", async () => {
      const { rows } = await f.db.query(`select proname from pg_proc p where pronamespace='public'::regnamespace and prorettype<>'trigger'::regtype
        and has_function_privilege('anon',p.oid,'execute') order by 1`);
      assert.deepEqual(rows.map(row => row.proname), ["ap_order_status", "current_user_has_permission", "get_current_user_company_id", "get_current_user_dealer_id",
        "get_current_user_role", "ingest_foundry_instrument_packet", "is_owner_or_admin", "record_instrument_rejection"]);
    });

    await t.test("PA2-001 a former employee reads no rows from any table", async () => {
      const { rows: tables } = await f.db.query(`select c.oid::regclass::text name from pg_class c where relnamespace='public'::regnamespace and relkind in ('r','p','v','m')
        and has_table_privilege('authenticated',c.oid,'select') order by 1`);
      assert.ok(tables.length > 300);
      const seen = [];
      await f.db.query("select set_config('request.jwt.claim.sub',$1,true)", [people.inactive]);
      await f.db.exec("set local role authenticated");
      let refused = 0;
      for (const { name } of tables) {
        await f.db.exec("savepoint one_table");
        try { if ((await f.db.query(`select 1 from ${name} limit 1`)).rows.length) seen.push(name); }
        catch (error) { assert.equal(error.code, "42501", name); refused += 1; await f.db.exec("rollback to savepoint one_table"); }
        await f.db.exec("release savepoint one_table");
      }
      const own = (await f.db.query("select id from app_users")).rows.map(row => row.id);
      await f.db.exec("reset role");
      assert.deepEqual(own, [people.inactive], "the sign-in screen reads only the person's own closed account");
      assert.ok(refused < tables.length / 2, "row security, not a missing grant, should be what hides most tables");
      // Lists every installation shares; they hold no company data.
      assert.deepEqual(seen, ["app_users", "outcome_metric_versions", "permissions", "subscription_plans"]);
    });

    await t.test("PA2-006 the installed Next.js release is past the audited advisories", () => {
      const lock = JSON.parse(readFileSync(new URL("../package-lock.json", import.meta.url), "utf8"));
      const [major, minor] = lock.packages["node_modules/next"].version.split(".").map(Number);
      assert.ok(major > 16 || (major === 16 && minor >= 5), lock.packages["node_modules/next"].version);
    });
  } finally { await f.rollback(); await f.close(); }
});
