import assert from "node:assert/strict";
import test from "node:test";
import { createPhase4Fixture } from "../scripts/lib/fs-phase4-fixture.mjs";
import { ids } from "../scripts/lib/fs-planning-fixture.mjs";
import { hasRouteAccess } from "../lib/auth/route-permissions.ts";

// The machines list is read through a shared function with its own role list. It must agree with the Machines route.
let f;
test.before(async () => { f = await createPhase4Fixture(); });
test.after(async () => { await f?.close(); });

test.beforeEach(async () => { await f.start(); });
test.afterEach(async () => { await f.rollback(); });

test("every role the Machines route lets in can load the machines list, and no other role can", async () => {
  const people = (await f.db.query("select id, role from app_users where company_id=$1 and is_active", [ids.company])).rows;
  const roles = new Set(people.map((person) => person.role));
  assert.ok(roles.has("production_manager") && roles.has("production"), "the fixture has the production roles");
  for (const { id, role } of people) {
    const read = f.asUser("select public.get_operation_database_page('machines','','{}'::jsonb,null,'asc',1,null,null) data", [], id);
    if (hasRouteAccess("/machines", role)) assert.ok(Array.isArray((await read)[0]?.data?.rows), `${role} gets the list itself`);
    else await assert.rejects(read, /Permission denied for this database|Authentication required/, role);
  }
});
