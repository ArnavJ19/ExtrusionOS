import test from "node:test";
import assert from "node:assert/strict";
import { createBatch6Fixture, ids as i } from "../scripts/lib/autopilot-batch6-fixture.mjs";

let f;
test.before(async () => { f = await createBatch6Fixture(); });
test.after(async () => { await f?.close(); });
test.beforeEach(() => f.start());
test.afterEach(() => f.rollback());

const id = n => `f5580000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const as = async (user, sql, parameters = []) => {
  await f.db.exec("savepoint reader");
  try {
    await f.db.query("select set_config('request.jwt.claim.sub',$1,true),set_config('request.jwt.claim.role','authenticated',true)", [user]);
    await f.db.exec("set local role authenticated");
    return await f.db.query(sql, parameters);
  } finally { await f.db.exec("rollback to savepoint reader"); }
};
const raw = async work => { await f.db.exec("reset role; set local session_replication_role=replica"); await work(); await f.db.exec("set local session_replication_role=origin"); };
const staff = {};
async function seedStaff() {
  await raw(async () => {
    for (const [n, role] of ["owner", "admin", "accounts", "sales_manager", "sales", "production_manager", "production", "quality", "viewer"].entries()) {
      staff[role] = id(n + 1);
      await f.db.query("insert into auth.users(id,email) values($1,$2)", [staff[role], `${role}@pilot.invalid`]);
      await f.db.query("insert into app_users(id,company_id,full_name,email,role,is_active) values($1,$2,$3,$4,$3,true)", [staff[role], i.company, role, `${role}@pilot.invalid`]);
    }
  });
}

test("a signed-in account cannot add its own staff row", async () => {
  const stranger = id(50);
  await raw(() => f.db.query("insert into auth.users(id,email) values($1,'stranger@pilot.invalid')", [stranger]));
  await assert.rejects(as(stranger, "insert into app_users(id,full_name,email,role) values($1,'Stranger','stranger@pilot.invalid','owner')", [stranger]), { code: "42501" });
  assert.equal((await f.db.query("select count(*)::int n from pg_policies where schemaname='public' and tablename='app_users' and cmd in ('INSERT','ALL') and permissive='PERMISSIVE'")).rows[0].n, 0);
});

test("only owner, admin and accounts reach supplier scrap bills; other documents keep their rules", async () => {
  await seedStaff();
  const bill = `${i.company}/scrap-receipt-bills/${id(60)}/bill.pdf`, drawing = `${i.company}/drawings/section.pdf`;
  await raw(async () => {
    // Supabase's Storage API supplies these grants; the replay stand-in must too, so that a refusal comes from the policies.
    await f.db.exec("grant usage on schema storage to authenticated; grant select,insert,update,delete on storage.objects to authenticated");
    for (const name of [bill, drawing]) await f.db.query("insert into storage.objects(bucket_id,name) values('documents',$1)", [name]);
  });
  const finance = ["owner", "admin", "accounts"];
  for (const [role, user] of Object.entries(staff)) {
    const names = (await as(user, "select name from storage.objects where bucket_id='documents'")).rows.map(r => r.name);
    assert.equal(names.includes(bill), finance.includes(role), `${role} reads the bill`);
    assert.equal(names.includes(drawing), true, `${role} reads the drawing`);
    const add = as(user, "insert into storage.objects(bucket_id,name) values('documents',$1)", [`${i.company}/scrap-receipt-bills/${id(61)}/new.pdf`]);
    if (finance.includes(role)) await add; else await assert.rejects(add, { code: "42501" }, `${role} adds a bill`);
  }
  for (const role of ["sales_manager", "production_manager", "quality"]) {
    assert.equal((await as(staff[role], "update storage.objects set name=name where name=$1", [bill])).affectedRows, 0, `${role} replaces the bill`);
    assert.equal((await as(staff[role], "update storage.objects set name=name where name=$1", [drawing])).affectedRows, 1, `${role} replaces the drawing`);
    await assert.rejects(as(staff[role], "update storage.objects set name=$2 where name=$1", [drawing, `${i.company}/scrap-receipt-bills/${id(62)}/moved.pdf`]), { code: "42501" });
  }
});

test("the old quotation route is closed and save_order_atomic only edits", async () => {
  await assert.rejects(as(i.owner, "select public.convert_quote_to_order_atomic($1,'{}')", [id(70)]), { code: "42501" });
  await assert.rejects(as(i.owner, "select public.save_order_atomic(null,$1)", [{ customer_id: i.customer2, quote_id: id(70) }]), /New orders are created from the approved quotation/);
  const { order } = await f.order({ kg: 600, pieces: 100 });
  const { rows: [saved] } = await f.db.query("select customer_id,order_date::text,priority from orders where id=$1", [order]);
  const edited = await as(i.owner, "select public.save_order_atomic($1,$2) id", [order, { ...saved, notes: "Call before loading" }]);
  assert.equal(edited.rows[0].id, order);
  const current = await f.db.query("select bool_or(has_function_privilege('authenticated',oid,'execute')) ok from pg_proc where pronamespace='public'::regnamespace and proname='create_order_from_quote_with_dealer_workflow_atomic'");
  assert.equal(current.rows[0].ok, true, "the route the order screen uses stays open");
});
