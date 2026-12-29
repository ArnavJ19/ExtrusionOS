import test from "node:test";
import assert from "node:assert/strict";
import { createBatch6Fixture, ids as i } from "../scripts/lib/autopilot-batch6-fixture.mjs";

// These lists were refused with "column reference is ambiguous" (42702) because a table alias had the same name as a
// record variable. PostgreSQL reports that only when the query runs, so each list has to be opened with a row in it.
let f;
test.before(async () => { f = await createBatch6Fixture(); });
test.after(async () => { await f?.close(); });
test.beforeEach(() => f.start());
test.afterEach(() => f.rollback());
const id = n => `f5560000-0000-4000-8000-${String(n).padStart(12, "0")}`;

test("billet length lists each active press with its saved limits", async () => {
  await f.seed("insert into machines(id,company_id,machine_name,machine_type,is_active) values($1,$2,'List press','extrusion_press',true)", [id(1), i.company]);
  await f.seed("insert into press_billet_settings(company_id,machine_id,min_billet_mm,max_billet_mm,butt_mm,runout_m,updated_by) values($1,$2,400,900,25,40,$3)", [i.company, id(1), i.owner]);
  const press = (await f.ap("ap_billet_length", "presses")).rows.find(row => row.machine_id === id(1));
  assert.equal(press.machine_name, "List press");
  assert.deepEqual([Number(press.settings.min_billet_mm), Number(press.settings.max_billet_mm)], [400, 900]);
  assert.equal("company_id" in press.settings, false);
});

test("quotation reprice history lists the saved run and who applied it", async () => {
  await f.seed(`insert into quote_reprice_runs(id,company_id,rate_day,fingerprint,quote_count,line_count,old_total,new_total,source,applied_by)
    values($1,$2,current_date,$3,2,3,100,110,'manual',$4)`, [id(2), i.company, "a".repeat(32), i.owner]);
  const list = await f.ap("ap_reprice", "runs", { page: 1 });
  assert.equal(list.total_count, 1);
  assert.deepEqual([list.rows[0].id, Number(list.rows[0].new_total)], [id(2), 110]);
  assert.equal(list.rows[0].applied_by, (await f.one("select full_name from app_users where id=$1", [i.owner])).full_name);
});

test("purchase requisitions are listed by status", async () => {
  await f.seed(`insert into purchase_requisitions(id,company_id,source_table,source_id,item_label,quantity,status,created_by)
    values($1,$2,'inventory_items',$1,'Open item',5,'open',$4),($3,$2,'inventory_items',$3,'Cancelled item',5,'cancelled',$4)`, [id(3), i.company, id(4), i.owner]);
  const listed = async status => (await f.ap("ap_reorder", "requisitions", { page: 1, status })).rows.map(row => row.item_label);
  assert.deepEqual(await listed("open"), ["Open item"]);
  assert.deepEqual((await listed("all")).sort(), ["Cancelled item", "Open item"]);
});

test("dispatch returns list the packed bundles of a delivered dispatch only", async () => {
  await f.seed("insert into dispatches(id,company_id,order_id,dispatch_number,dispatch_date,delivery_status,actual_dispatched_at,total_weight_kg,number_of_bundles) values($1,$2,$3,'LIST-D',current_date,'delivered',now(),10,1)", [id(5), i.company, i.order]);
  await f.seed("insert into packing_list_items(id,company_id,dispatch_id,profile_id,bundle_number,number_of_pieces,gross_weight_kg,tare_weight_kg,net_length_m) values($1,$2,$3,$4,'LIST-B',10,12,2,10)", [id(6), i.company, id(5), i.profile]);
  const list = () => f.ap("connected_return_command", "sources.list", { dispatch_id: id(5), page: 1 });
  const { items } = await list();
  assert.deepEqual([items.length, items[0].bundle_number, Number(items[0].net_weight_kg), Number(items[0].received_kg)], [1, "LIST-B", 10, 0]);
  await f.seed("update dispatches set delivery_status='pending' where id=$1", [id(5)]);
  await assert.rejects(list, /departed delivered, returned or damaged dispatch is required/);
});

test("no database function gives a table alias the name of one of its record variables", async () => {
  const { rows } = await f.db.query(`with f as (
      select p.oid, p.prosrc src from pg_proc p join pg_language l on l.oid=p.prolang
      where l.lanname='plpgsql' and p.pronamespace in ('public'::regnamespace,'private'::regnamespace) and p.prosrc !~ '#variable_conflict'),
    v as (select distinct oid, lower(m[1]) name from f, regexp_matches(src,'(?:declare|;)\\s*([a-z_][a-z0-9_]*)\\s+(?:record|(?:public|private)\\.[a-z_0-9]+(?:%rowtype)?)\\s*(?=;|:=)','gi') m),
    a as (select distinct oid, lower(m[1]) name from f, regexp_matches(src,'(?:from|join)\\s+(?:public|private|auth)\\.[a-z_0-9]+\\s+(?:as\\s+)?([a-z_][a-z0-9_]*)','gi') m)
    select v.oid::regprocedure::text||' '||v.name clash from v join a on (a.oid,a.name)=(v.oid,v.name) order by 1`);
  assert.deepEqual(rows.map(row => row.clash), []);
});
