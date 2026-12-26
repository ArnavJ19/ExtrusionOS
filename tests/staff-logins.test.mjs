import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  canCreateLoginForRole, canResetPasswordFor, createStaffLoginSchema, internalStaffEmail, isInternalStaffEmail,
  parseLoginIdentifier, resetStaffPasswordSchema, staffLoginDomain,
} from "../lib/auth/staff-logins.ts";
import { sendEmail } from "../lib/communications/email.ts";

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const roleId = "f9100000-0000-4000-8000-000000000001";

test("usernames map to an internal sign-in address and the login box accepts either form", () => {
  assert.equal(internalStaffEmail(" Ramesh.Press "), "ramesh.press@staff.omalco.internal");
  assert.equal(isInternalStaffEmail("ramesh.press@staff.omalco.internal"), true);
  assert.equal(isInternalStaffEmail("owner@omalco.com"), false);
  assert.equal(staffLoginDomain({ STAFF_LOGIN_EMAIL_DOMAIN: "Login.Omalco.IN" }), "login.omalco.in");
  assert.equal(staffLoginDomain({ STAFF_LOGIN_EMAIL_DOMAIN: "not a domain" }), "staff.omalco.internal");
  assert.deepEqual(parseLoginIdentifier("Ramesh.Press"), { kind: "username", username: "ramesh.press" });
  assert.deepEqual(parseLoginIdentifier("Owner@Omalco.com "), { kind: "email", email: "owner@omalco.com" });
  assert.equal(parseLoginIdentifier("ab"), null);
  assert.equal(parseLoginIdentifier("has space"), null);
});

test("the create-login form validates username, optional email and password strength", () => {
  const base = { full_name: "Ramesh Kumar", username: "Ramesh.Press", password: "Press2026", role_id: roleId };
  const parsed = createStaffLoginSchema.parse(base);
  assert.equal(parsed.username, "ramesh.press");
  assert.equal(parsed.email, null);
  assert.equal(parsed.dealer_id, null);
  assert.equal(createStaffLoginSchema.parse({ ...base, email: " Ramesh@Omalco.com " }).email, "ramesh@omalco.com");
  assert.equal(createStaffLoginSchema.safeParse({ ...base, email: "not-an-email" }).success, false);
  assert.equal(createStaffLoginSchema.safeParse({ ...base, password: "short1A" }).success, false);
  assert.equal(createStaffLoginSchema.safeParse({ ...base, password: "alllowercase1" }).success, false);
  assert.equal(createStaffLoginSchema.safeParse({ ...base, username: "-bad" }).success, false);
  assert.equal(createStaffLoginSchema.safeParse({ ...base, company_id: roleId }).success, false, "company is never taken from the client");
  assert.equal(resetStaffPasswordSchema.safeParse({ password: "NewPass99" }).success, true);
});

test("owners create any role; admins every role except owner and admin; nobody resets their own password here", () => {
  for (const role of ["owner", "admin", "production", "quality", "dealer_staff"]) assert.equal(canCreateLoginForRole("owner", role), true);
  assert.equal(canCreateLoginForRole("admin", "owner"), false);
  assert.equal(canCreateLoginForRole("admin", "admin"), false);
  assert.equal(canCreateLoginForRole("admin", "dispatch"), true);
  assert.equal(canCreateLoginForRole("factory_manager", "production"), false);
  assert.equal(canResetPasswordFor("owner", "a", { id: "a", role: "owner" }), false);
  assert.equal(canResetPasswordFor("owner", "a", { id: "b", role: "admin" }), true);
  assert.equal(canResetPasswordFor("admin", "a", { id: "b", role: "admin" }), false);
  assert.equal(canResetPasswordFor("admin", "a", { id: "b", role: "accounts" }), true);
});

test("no mail is sent to an internal sign-in address", async () => {
  const result = await sendEmail({ to: "ramesh.press@staff.omalco.internal", subject: "x", text: "x" });
  assert.deepEqual(result, { success: false, error: "This staff member has no email address on file." });
});

test("the server routes derive authority on the server and keep the service key server-side", () => {
  const create = read("app/api/access/logins/route.ts");
  assert.match(create, /\["owner", "admin"\]\.includes\(context\.role\)/);
  assert.match(create, /rpc\("create_staff_login"/);
  assert.match(create, /finishStaffLogin\(input, email, invitationId, tokenHash\)/);
  assert.doesNotMatch(create, /company_id/);
  // The second half is shared with the dealer login route and can only run on the server.
  const finish = read("lib/auth/staff-login-server.ts");
  assert.match(finish, /^import "server-only";/);
  assert.match(finish, /rpc\("activate_staff_login"/);
  assert.match(finish, /email_confirm: true/);
  assert.match(finish, /async function abandon[\s\S]*deleteUser/);
  const dealer = read("app/api/ims/logins/route.ts");
  assert.match(dealer, /if \(!hq && session\.role !== "dealer_admin"\) return no/);
  assert.match(dealer, /if \(input\.kind !== "dealer_staff"\) return no/);
  assert.match(dealer, /rpc\("trade_staff_login", \{ p_payload: base \}\)/, "a dealer's request carries no dealer and no role");
  const reset = read("app/api/access/logins/[id]/password/route.ts");
  assert.match(reset, /rpc\("authorize_staff_password_reset"[\s\S]*updateUserById/);
  const forms = read("components/modules/settings/staff-login-forms.tsx");
  assert.match(forms, /^"use client";/);
  assert.doesNotMatch(forms, /SUPABASE_SERVICE_ROLE_KEY|supabase\/admin/);
  const login = read("components/modules/auth-forms.tsx");
  assert.match(login, /Username or email/);
  assert.match(login, /signInStaffAction\(\{ identifier, password \}\)/);
  const action = read("lib/actions/staff-security.ts");
  assert.match(action, /resolveLoginEmail\(identifier\)/);
  assert.match(action, /Username, email or password is incorrect\./);
});

test("the migration is additive and grants each command to the right caller", () => {
  const sql = read("supabase/migrations/20261207100000_staff_direct_logins.sql");
  assert.doesNotMatch(sql, /drop table|drop column|delete from|truncate/i);
  assert.match(sql, /grant execute on function public\.create_staff_login\(jsonb\) to authenticated/);
  assert.match(sql, /grant execute on function public\.activate_staff_login\(uuid, uuid, text\) to service_role/);
  assert.match(sql, /revoke all on function public\.activate_staff_login\(uuid, uuid, text\) from public, anon, authenticated/);
  assert.match(sql, /actor_role = 'admin' and assigned\.role_key in \('owner', 'admin'\)/);
  assert.match(sql, /or new\.username is distinct from old\.username/);
  for (const role of ["sales_manager", "production_manager", "production", "dispatch_manager", "dispatch", "quality"]) {
    assert.match(sql, new RegExp(`\\('${role}','`));
  }
});
