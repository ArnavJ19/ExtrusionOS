import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { replayMigrationChain } from "../scripts/lib/migration-chain-replay.mjs";

const id = n => `f9100000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const hash = digit => String(digit).repeat(64);

test("owner and admin create username logins for all 15 default roles", async t => {
  const { db, failures } = await replayMigrationChain();
  try {
    assert.deepEqual(failures, []);
    const [company, owner, admin, salesperson] = [id(1), id(2), id(3), id(4)];
    const one = async (sql, values) => (await db.query(sql, values)).rows[0];
    async function actor(user) {
      await db.exec("reset role");
      await db.query("select set_config('request.jwt.claim.sub',$1,false)", [user ?? ""]);
      if (user) await db.exec("set role authenticated");
    }
    const roleId = async key => (await one("select id from public.roles where company_id=$1 and role_key=$2", [company, key])).id;
    const request = async body => (await one("select public.create_staff_login($1::jsonb) as r", [JSON.stringify(body)])).r;
    const payload = async (username, roleKey, extra = {}) => ({
      full_name: `Staff ${username}`, username, email: `${username}@staff.omalco.internal`,
      role_id: await roleId(roleKey), token_hash: createHash("sha256").update(username).digest("hex"), ...extra,
    });
    async function activate(invitation, user, email, tokenHash) {
      await actor(null);
      await db.query("insert into auth.users(id,email) values ($1,$2)", [user, email]);
      await db.exec("set role service_role");
      const result = (await one("select public.activate_staff_login($1,$2,$3) as r", [invitation, user, tokenHash])).r;
      await db.exec("reset role");
      return result;
    }

    await db.query("insert into public.companies(id,name) values ($1,'Omalco Extrusion')", [company]);
    for (const [person, role] of [[owner, "owner"], [admin, "admin"], [salesperson, "sales"]]) {
      await db.query("insert into auth.users(id,email) values ($1,$2)", [person, `${role}@example.com`]);
      await db.query("insert into public.app_users(id,company_id,email,full_name,role,is_active) values ($1,$2,$3,$4,$4,true)", [person, company, `${role}@example.com`, role]);
    }
    await db.query("select public.seed_default_roles_for_company($1)", [company]);

    await t.test("the seed creates all 15 roles and the full permission catalogue", async () => {
      const roles = (await db.query("select role_key from public.roles where company_id=$1 and is_system order by role_key", [company])).rows.map(r => r.role_key);
      assert.deepEqual(roles, ["accounts", "admin", "dealer_admin", "dealer_staff", "dispatch", "dispatch_manager", "factory_manager", "inventory_manager",
        "owner", "production", "production_manager", "quality", "sales", "sales_manager", "viewer"]);
      assert.ok((await one("select count(*)::int n from public.permissions")).n >= 26);
      const ownerPerms = await one("select count(*)::int n from public.role_permissions rp join public.roles r on r.id=rp.role_id where r.company_id=$1 and r.role_key='owner'", [company]);
      assert.equal(ownerPerms.n, 26);
      const qc = (await db.query("select permission_key from public.role_permissions rp join public.roles r on r.id=rp.role_id where r.company_id=$1 and r.role_key='quality' order by 1", [company])).rows.map(r => r.permission_key);
      assert.deepEqual(qc, ["edit_orders", "view_inventory", "view_orders"]);
    });

    await t.test("an owner creates a press login and the username is bound on activation", async () => {
      await actor(owner);
      const p = await payload("ramesh.press", "production", { department: "Press" });
      const created = await request(p);
      assert.equal(created.username, "ramesh.press");
      assert.equal(created.role_key, "production");
      assert.equal((await activate(created.id, id(20), p.email, p.token_hash)).status, "accepted");
      const user = await one("select username, role, email, department, invited_by from public.app_users where id=$1", [id(20)]);
      assert.deepEqual(user, { username: "ramesh.press", role: "production", email: "ramesh.press@staff.omalco.internal", department: "Press", invited_by: owner });
      assert.equal((await one("select count(*)::int n from public.audit_logs where entity_id=$1 and action='staff_login_created'", [id(20)])).n, 1);
    });

    await t.test("an activation with the wrong identity or token is refused", async () => {
      await actor(owner);
      const p = await payload("wrong.token", "viewer");
      const created = await request(p);
      assert.equal((await activate(created.id, id(30), p.email, hash(7))).status, "credential_changed");
      assert.equal((await one("select count(*)::int n from public.app_users where id=$1", [id(30)])).n, 0);
    });

    await t.test("an admin creates staff logins but not owner or admin logins", async () => {
      await actor(admin);
      const qc = await payload("sunita.qc", "quality", { email: "sunita@example.com" });
      const created = await request(qc);
      assert.equal((await activate(created.id, id(21), qc.email, qc.token_hash)).status, "accepted");
      await actor(admin);
      await assert.rejects(async () => request(await payload("second.admin", "admin")), { code: "42501" });
      await assert.rejects(async () => request(await payload("second.owner", "owner")), { code: "42501" });
      await actor(owner);
      assert.equal((await request(await payload("plant.admin", "admin"))).role_key, "admin");
    });

    await t.test("other roles cannot create logins and the activation step is service-role only", async () => {
      await actor(salesperson);
      await assert.rejects(async () => request(await payload("sneaky.user", "viewer")), { code: "42501" });
      await actor(owner);
      const p = await payload("dispatch.one", "dispatch");
      const created = await request(p);
      await assert.rejects(() => one("select public.activate_staff_login($1,$2,$3)", [created.id, owner, p.token_hash]), { code: "42501" });
    });

    await t.test("usernames and emails are unique and formats are enforced", async () => {
      await actor(owner);
      await assert.rejects(async () => request(await payload("ramesh.press", "dispatch", { email: "other@staff.omalco.internal" })), { code: "23505" });
      await assert.rejects(async () => request(await payload("ramesh.two", "dispatch", { email: "ramesh.press@staff.omalco.internal" })), { code: "23505" });
      await assert.rejects(async () => request(await payload("dispatch.one", "sales", { email: "x1@staff.omalco.internal" })), { code: "23505" });
      await assert.rejects(async () => request(await payload("Bad Name", "sales", { email: "x2@staff.omalco.internal" })), { code: "23514" });
      await assert.rejects(async () => request(await payload("dealer.guy", "dealer_staff")), { code: "23514" });
      await actor(null);
      await assert.rejects(() => db.query("update public.app_users set username='UPPER' where id=$1", [id(20)]), { code: "23514" });
    });

    await t.test("password resets follow the same owner/admin rule and are audited", async () => {
      const reset = async target => (await one("select public.authorize_staff_password_reset($1) as r", [target])).r;
      await actor(admin);
      assert.equal((await reset(id(20))).username, "ramesh.press");
      await assert.rejects(() => reset(owner), { code: "42501" });
      await assert.rejects(() => reset(admin), { code: "42501" });
      await actor(owner);
      assert.equal((await reset(admin)).id, admin);
      await actor(salesperson);
      await assert.rejects(() => reset(id(20)), { code: "42501" });
      await actor(null);
      assert.equal((await one("select count(*)::int n from public.audit_logs where action='staff_password_reset'")).n, 2);
    });

    await t.test("staff cannot rename their own login", async () => {
      await actor(id(20));
      await db.query("update public.app_users set username='renamed' where id=$1", [id(20)]).catch(() => null);
      await actor(null);
      assert.equal((await one("select username from public.app_users where id=$1", [id(20)])).username, "ramesh.press");
    });
  } finally {
    await db.close();
  }
});
