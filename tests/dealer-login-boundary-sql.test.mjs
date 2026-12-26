import test from "node:test";
import assert from "node:assert/strict";
import { createBatch6Fixture, ids as i } from "../scripts/lib/autopilot-batch6-fixture.mjs";

let f;
test.before(async () => { f = await createBatch6Fixture(); });
test.after(async () => { await f?.close(); });
test.beforeEach(() => f.start());
test.afterEach(() => f.rollback());

const id = n => `f5570000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const mine = id(1), theirs = id(2), dealer = id(3), unassigned = id(4);
const read = async (user, sql, parameters = []) => {
  await f.db.exec("savepoint reader");
  try {
    await f.db.query("select set_config('request.jwt.claim.sub',$1,true),set_config('request.jwt.claim.role','authenticated',true)", [user]);
    await f.db.exec("set local role authenticated");
    return await f.db.query(sql, parameters);
  } finally { await f.db.exec("rollback to savepoint reader"); }
};
const rows = async (...call) => (await read(...call)).rows;
const affected = async (...call) => (await read(...call)).affectedRows;
const raw = async work => { await f.db.exec("reset role; set local session_replication_role=replica"); await work(); await f.db.exec("set local session_replication_role=origin"); };
// 20261224106000 takes the direct write permission away from everyone. The row rules are a second lock, so they are also
// checked with the permission given back.
const permitWrites = table => raw(() => f.db.exec(`grant insert, update on public.${table} to authenticated`));
async function logins(role = "dealer_staff") {
  await raw(async () => {
    for (const [user, dealership] of [[dealer, mine], [unassigned, null]]) {
      await f.db.query("insert into auth.users(id,email) values($1,$2)", [user, `${user}@dealer.invalid`]);
      await f.db.query("insert into app_users(id,company_id,full_name,email,role,is_active,dealer_id) values($1,$2,'Dealer login',$3,$4,true,$5)", [user, i.company, `${user}@dealer.invalid`, role, dealership]);
    }
  });
}

// One unrelated row of the same company goes into every table a signed-in user has rights on. A new table that a dealer
// can read by company alone fails this test until it is given the boundary or is added to the list on purpose.
const shared = /^(aluminium_profiles|app_users|companies|entity_types|feature_flags|olo_exception_types|permissions|subscription_plans|outcome_metric_versions|pcda_master_[a-z_]+)$/;
const plant = `do $$ declare rec record; col record; cols text; vals text; drops text; seen bigint; readable text;
begin
  for rec in select pc.oid, pc.relname from pg_class pc where pc.relnamespace='public'::regnamespace and pc.relkind in ('r','p') and not pc.relispartition
      and has_any_column_privilege('authenticated',pc.oid,'select') order by 2 loop
    begin
      select string_agg(format('alter table public.%I drop constraint %I cascade',rec.relname,conname),';') into drops from pg_constraint where conrelid=rec.oid and contype in ('c','x');
      if drops is not null then execute drops; end if;
      cols:=''; vals:='';
      for col in select a.attname, format_type(a.atttypid,null) ty, (select e.enumlabel from pg_enum e where e.enumtypid=a.atttypid limit 1) label from pg_attribute a
          where a.attrelid=rec.oid and a.attnum>0 and not a.attisdropped and a.attidentity='' and a.attgenerated='' and ((a.attnotnull and not a.atthasdef) or a.attname in ('company_id','id')) loop
        cols:=cols||','||quote_ident(col.attname);
        vals:=vals||','||case when col.attname='company_id' then quote_literal('${i.company}') when col.label is not null then quote_literal(col.label) when col.ty='uuid' then 'gen_random_uuid()'
          when col.ty like 'timestamp%' then 'now()' when col.ty='date' then 'current_date' when col.ty like 'time%' then quote_literal('08:00') when col.ty in ('jsonb','json') or col.ty like '%[]' then quote_literal('{}')
          when col.ty like '%range' then quote_literal('empty') when col.ty='boolean' then 'true' when col.ty in ('text','character varying','character','bpchar','citext') then quote_literal('PLANTED')
          when col.ty='bytea' then quote_literal('') when col.ty='interval' then quote_literal('1 day') else '1' end;
      end loop;
      execute format('insert into public.%I(%s) values(%s)',rec.relname,substr(cols,2),substr(vals,2));
    exception when unique_violation then null; -- the fixture already holds this company's row
      when others then insert into planted values(rec.relname,null,sqlerrm); continue; end;
    select quote_ident(attname) into readable from pg_attribute where attrelid=rec.oid and attnum>0 and not attisdropped and has_column_privilege('authenticated',rec.oid,attnum,'select') order by attnum limit 1;
    begin
      set local role authenticated;
      execute format('select count(*) from (select %s from public.%I limit 5) q',readable,rec.relname) into seen; reset role;
      insert into planted values(rec.relname,seen>0,null);
    exception when others then reset role; insert into planted values(rec.relname,null,sqlerrm); end;
  end loop;
end $$`;

for (const [label, role, user] of [["dealer admin", "dealer_admin", dealer], ["dealer staff", "dealer_staff", dealer], ["dealer login without a dealership", "dealer_staff", unassigned]]) {
  test(`${label}: no table shows an unrelated factory record`, async () => {
    await logins(role);
    await f.db.exec("reset role; set local session_replication_role=replica; create temp table planted(name text, visible boolean, problem text) on commit drop");
    await f.db.query("select set_config('request.jwt.claim.sub',$1,true),set_config('request.jwt.claim.role','authenticated',true)", [user]);
    await f.db.exec(plant);
    const result = (await f.db.query("select * from planted")).rows;
    assert.ok(result.filter(row => row.visible !== null).length > 400, "the check reached the schema");
    assert.deepEqual(result.filter(row => row.visible === null && !(row.name === "portal_users" && /infinite recursion/.test(row.problem))).map(row => `${row.name}: ${row.problem}`), [], "every table was checked; portal_users has an older self-referring rule that refuses everyone");
    assert.deepEqual(result.filter(row => row.visible && !shared.test(row.name)).map(row => row.name), []);
  });
}

test("a dealer still sees its own stock use, status history, locations and notices, and no dispatch row", async () => {
  await logins();
  await raw(async () => {
    for (const [n, dealership] of [[10, mine], [20, theirs]]) {
      await f.db.query("insert into dealers(id,company_id,dealer_name,dealer_code) values($1,$2,$3,$3)", [dealership, i.company, `DEALER-${n}`]);
      await f.db.query("insert into orders(id,company_id,order_number,customer_id,order_date,dealer_id) values($1,$2,$3,$4,current_date,$5)", [id(n), i.company, `DEALER-${n}`, i.customer, dealership]);
      await f.db.query("insert into dispatches(id,company_id,order_id,dispatch_number,dispatch_date) values($1,$2,$3,$4,current_date)", [id(n + 1), i.company, id(n), `DEALER-${n}`]);
      await f.db.query("insert into order_dealer_stock_fulfillments(id,company_id,order_id,quote_id,quote_item_id,profile_id,profile_stock_batch_id,fulfilled_weight_kg) values($1,$2,$3,$1,$1,$4,$1,5)", [id(n + 2), i.company, id(n), i.profile]);
      await f.db.query("insert into dealer_orders(id,company_id,dealer_id,order_number) values($1,$2,$3,$4)", [id(n + 3), i.company, dealership, `DEALER-${n}`]);
      await f.db.query("insert into dealer_order_status_history(id,company_id,dealer_order_id,new_status) values($1,$2,$3,'accepted_by_factory')", [id(n + 4), i.company, id(n + 3)]);
      await f.db.query("insert into inventory_locations(id,company_id,dealer_id,location_code,location_name,location_type) values($1,$2,$3,$4,$4,'dealer')", [id(n + 5), i.company, dealership, `DEALER-${n}`]);
      await f.db.query("insert into notifications(id,company_id,title,dealer_id) values($1,$2,$3,$4)", [id(n + 6), i.company, `DEALER-${n}`, dealership]);
    }
    await f.db.query("insert into notifications(id,company_id,title) values($1,$2,'FACTORY')", [id(30), i.company]);
  });
  const tables = { order_dealer_stock_fulfillments: 2, dealer_order_status_history: 4, inventory_locations: 5, notifications: 6 };
  for (const [table, offset] of Object.entries(tables)) {
    const both = [id(10 + offset), id(20 + offset)];
    const visible = async user => (await rows(user, `select id from ${table} where id=any($1::uuid[]) order by id`, [both])).map(row => row.id);
    assert.deepEqual(await visible(dealer), [both[0]], `${table}: only the dealer's own row`);
    assert.deepEqual(await visible(unassigned), [], `${table}: nothing without a dealership`);
    assert.deepEqual(await visible(i.owner), both, `${table}: staff see both`);
  }
  assert.deepEqual(await rows(dealer, "select id from dispatches where id=any($1::uuid[])", [[id(11), id(21)]]), [], "dispatches reach a dealer only through dealer_order_dispatches");
  assert.deepEqual(await rows(dealer, "select id from notifications where id=$1", [id(30)]), [], "a factory-wide notice is not for dealers");
  assert.equal((await rows(i.owner, "select id from notifications where id=$1", [id(30)])).length, 1);
  const addHistory = () => rows(dealer, "insert into dealer_order_status_history(company_id,dealer_order_id,new_status) values($1,$2,'accepted_by_factory')", [i.company, id(13)]);
  await assert.rejects(addHistory(), /permission denied/);
  await permitWrites("dealer_order_status_history");
  await assert.rejects(addHistory(), /row-level security/);
});

test("a dealer cannot read or change document records or factory metal", async () => {
  await logins();
  await raw(async () => {
    await f.db.query("insert into documents(id,company_id,related_entity_type,related_entity_id,document_type,file_name,file_url) values($1,$2,'order',$1,'other','a.pdf','a.pdf')", [id(40), i.company]);
    await f.db.query("insert into foundry_aluminium_scrap(id,company_id,scrap_number,scrap_source,scrap_quality,weight_kg,received_date) values($1,$2,'DEALER-SCRAP','in_house','clean',10,current_date)", [id(41), i.company]);
  });
  const rename = "update documents set file_name='changed.pdf' where id=$1 returning id";
  assert.deepEqual(await rows(dealer, "select id from documents where id=$1", [id(40)]), []);
  for (const user of [dealer, i.owner]) await assert.rejects(rows(user, rename, [id(40)]), /permission denied/);
  await permitWrites("documents");
  assert.deepEqual(await rows(dealer, rename, [id(40)]), []);
  // Without a filter or a returned column only the write rule stands in the way, not the read rule.
  assert.equal(await affected(dealer, "update documents set file_name='changed.pdf'"), 0);
  await assert.rejects(rows(dealer, "insert into documents(company_id,related_entity_type,related_entity_id,document_type,file_name,file_url) values($1,'order',$2,'other','b.pdf','b.pdf')", [i.company, id(40)]), /row-level security/);
  assert.equal((await rows(i.owner, rename, [id(40)])).length, 1);
  const metal = "select id from foundry_aluminium_scrap_authorized where id=$1";
  assert.deepEqual(await rows(dealer, metal, [id(41)]), []);
  assert.equal((await rows(i.owner, metal, [id(41)])).length, 1);
});

test("a dealer can load the company logo but no factory file, and can change neither", async () => {
  await logins();
  const buckets = ["company-assets", "die-drawings", "dispatch-documents", "profile-drawings", "quote-pdfs", "reports"];
  await raw(async () => {
    await f.db.exec("grant usage on schema storage to authenticated; grant all on storage.objects to authenticated");
    for (const bucket of buckets) await f.db.query("insert into storage.objects(bucket_id,name) values($1,$2)", [bucket, `${i.company}/dealer-check.pdf`]);
  });
  const names = async (user, sql) => (await rows(user, sql)).map(row => row.bucket_id).sort();
  const list = "select bucket_id from storage.objects where name like '%/dealer-check.pdf'", replace = "update storage.objects set name=name where name like '%/dealer-check.pdf' returning bucket_id", remove = "delete from storage.objects where name like '%/dealer-check.pdf' returning bucket_id";
  assert.deepEqual(await names(dealer, list), ["company-assets"]);
  assert.deepEqual(await names(dealer, replace), []);
  assert.deepEqual(await names(dealer, remove), []);
  await assert.rejects(rows(dealer, `insert into storage.objects(bucket_id,name) values('die-drawings','${i.company}/new.pdf')`), /row-level security/);
  assert.deepEqual(await names(i.owner, list), buckets);
});
