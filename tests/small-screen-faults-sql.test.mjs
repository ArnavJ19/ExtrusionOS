import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { createPhase4Fixture } from "../scripts/lib/fs-phase4-fixture.mjs";
import { ids } from "../scripts/lib/fs-planning-fixture.mjs";
import { can } from "../lib/auth/permissions.ts";

let f, people;
test.before(async () => {
  f = await createPhase4Fixture();
  people = (await f.db.query("select distinct on (role) id, role from app_users where company_id=$1 and is_active and dealer_id is null and role not like 'dealer%' order by role, id", [ids.company])).rows;
});
test.after(async () => { await f?.close(); });
test.beforeEach(async () => { await f.start(); });
test.afterEach(async () => { await f.rollback(); });

test("each person completes and reopens their own task; nobody but owner and admin touches another person's", async () => {
  assert.ok(people.length >= 10, `only ${people.length} roles in the fixture`);
  const owner = people.find((p) => p.role === "owner").id;
  const create = async (assignee) => (await f.asUser("select public.create_manual_task($1,$2) saved", [f.next(), { title: "Check the rack", assigned_to: assignee }], owner))[0].saved.id;
  const set = (task, status, actor) => f.asUser("select public.set_manual_task_status($1,$2) saved", [task, status], actor).then(([row]) => row.saved);
  for (const { id, role } of people) {
    const own = await create(id), other = await create(role === "owner" ? people.find((p) => p.role === "admin").id : owner);
    if (role === "viewer") { await assert.rejects(set(own, "completed", id), { code: "42501" }, role); continue; }
    const done = await set(own, "completed", id);
    assert.equal(done.status, "completed", role); assert.ok(done.completed_at, role);
    assert.equal((await set(own, "in_progress", id)).completed_at, null, role);
    if (["owner", "admin"].includes(role)) { assert.equal((await set(other, "completed", id)).status, "completed", role); continue; }
    await assert.rejects(set(other, "completed", id), { code: "42501" }, role);
    if (["sales_manager", "factory_manager"].includes(role)) assert.equal((await set(own, "cancelled", id)).status, "cancelled", role);
    else {
      await assert.rejects(set(own, "cancelled", id), { code: "42501" }, role);
      await set(own, "cancelled", owner);
      await assert.rejects(set(own, "open", id), { code: "42501" }, role);
    }
  }
});

test("the quotation assistant can read every setting it asks for, and sales still cannot see margins", async () => {
  const columns = readFileSync("app/api/ai/quotation-assistant/route.ts", "utf8").match(/from\("company_settings_authorized"\)\s*\.select\("([^"]+)"\)/)[1];
  await f.raw("update company_settings set default_margin_percent=12, minimum_margin_percent=8, ai_enabled=true where company_id=$1", [ids.company]);
  const settings = async (role) => (await f.asUser(`select ${columns} from public.company_settings_authorized`, [], people.find((p) => p.role === role).id))[0];
  const sales = await settings("sales"), owner = await settings("owner");
  assert.equal(sales.ai_enabled, true); assert.equal(sales.default_margin_percent, null); assert.equal(sales.minimum_margin_percent, null);
  assert.equal(Number(owner.default_margin_percent), 12);
  const options = (await f.db.query("select reloptions::text o from pg_class where oid='public.company_settings_authorized'::regclass")).rows[0].o;
  assert.match(options, /security_barrier=true/);
});

test("the profile list opens for exactly the roles whose page opens", async () => {
  for (const { id, role } of people) {
    const list = f.asUser("select public.get_operation_database_page('profiles','','{}'::jsonb,null,'asc',1,null,null) data", [], id);
    if (can(role, "read", "profiles")) assert.ok(Array.isArray((await list)[0]?.data?.rows), role);
    else await assert.rejects(list, /Permission denied for this database/, role);
  }
});

test("every plain column a screen asks for exists", async () => {
  const real = new Map();
  for (const { t, c } of (await f.db.query("select c.relname t, a.attname c from pg_class c join pg_attribute a on a.attrelid=c.oid where c.relnamespace='public'::regnamespace and c.relkind in ('r','v','m','p') and a.attnum>0 and not a.attisdropped")).rows) real.set(t, (real.get(t) ?? new Set()).add(c));
  const walk = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(join(d, e.name)) : /\.tsx?$/.test(e.name) ? [join(d, e.name)] : []);
  const missing = []; let checked = 0;
  for (const file of ["app", "components", "lib"].flatMap(walk)) for (const [, table, select] of readFileSync(file, "utf8").matchAll(/\.from\("(\w+)"\)\s*\.select\("([^"]*)"/g)) {
    if (!real.has(table)) { missing.push(`${file}: no table ${table}`); continue; }
    let plain = select, before; // joined tables are checked by embedded-links-sql
    do { before = plain; plain = plain.replace(/[\w:!]+\s*\([^()]*\)/g, ""); } while (plain !== before);
    for (const part of plain.split(",").map((x) => x.trim()).filter((x) => x && x !== "*")) {
      const column = part.split(":").pop().split(/->|::/)[0].trim(); checked += 1;
      if (!real.get(table).has(column)) missing.push(`${file}: ${table}.${column}`);
    }
  }
  assert.ok(checked > 3000, `only ${checked} columns were checked`);
  assert.deepEqual(missing, []);
});
