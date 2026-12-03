import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import { assertLocalAcceptanceTarget, localAcceptanceProject, localRows, localSql, sqlLiteral as literal } from "./lib/local-acceptance-db.mjs";

assert.equal(process.argv.length, 4, "Usage: seed-local-acceptance.mjs local-status.private.json fixtures.private.json");
assertLocalAcceptanceTarget();
const connection = JSON.parse(readFileSync(process.argv[2], "utf8"));
assert.equal(connection.API_URL, "http://127.0.0.1:55431", "Only the dedicated local API is accepted.");
const fixturePath = process.argv[3];
const state = existsSync(fixturePath) ? JSON.parse(readFileSync(fixturePath, "utf8"))
  : { project: localAcceptanceProject, status: "seeding", users: {}, companies: {}, dealers: {}, masters: {} };
assert.equal(state.project, localAcceptanceProject);
const save = () => writeFileSync(fixturePath, JSON.stringify(state, null, 2) + "\n");
const admin = createClient(connection.API_URL, connection.SERVICE_ROLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
const client = () => createClient(connection.API_URL, connection.ANON_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
const check = (result, label) => { if (result.error) throw new Error(`${label}: ${result.error.message}`); return result.data; };
if (!existsSync(fixturePath)) {
  assert.equal(localRows("select count(*)::int as count from public.app_users")[0].count, 0, "Existing local business users must be reviewed before fixture creation.");
  save();
}

async function account(key, role, companyKey, dealerKey = null, active = true) {
  let user = state.users[key];
  if (!user) {
    const password = `${randomUUID()}!Aa9`;
    const email = `extrusionos.acceptance.${key}@example.invalid`;
    const created = check(await admin.auth.admin.createUser({ email, password, email_confirm: true,
      user_metadata: { full_name: `Synthetic acceptance ${key}` } }), `Create local ${key}`);
    user = state.users[key] = { id: created.user.id, email, password, role, companyKey, active };
    save();
  }
  const signedIn = client();
  check(await signedIn.auth.signInWithPassword({ email: user.email, password: user.password }), `Sign in local ${key}`);
  if (!state.companies[companyKey]) {
    const existing = localRows(`select company_id from public.app_users where id=${literal(user.id)}`)[0];
    const companyId = existing?.company_id ?? check(await signedIn.rpc("onboard_company_atomic", {
      p_company: { name: `[ACCEPTANCE] Synthetic Company ${companyKey}`, legal_name: `[ACCEPTANCE] Synthetic Company ${companyKey}`,
        city: "Pune", state: "Maharashtra", billing_address: "Synthetic local acceptance fixture" },
      p_profile: { full_name: `Synthetic acceptance owner ${companyKey}`, phone: "9999999999" },
    }), `Onboard local company ${companyKey}`);
    state.companies[companyKey] = companyId;
    save();
  }
  const companyId = state.companies[companyKey];
  const dealerId = dealerKey ? state.dealers[dealerKey] : null;
  localSql(`insert into public.app_users(id,company_id,full_name,email,role,is_active,status,dealer_id)
    values(${literal(user.id)},${literal(companyId)},${literal(`Synthetic acceptance ${key}`)},${literal(user.email)},${literal(role)},${active},${literal(active ? "active" : "deactivated")},${dealerId ? literal(dealerId) : "null"})
    on conflict(id) do nothing;`);
  const actual = localRows(`select company_id,role,is_active,dealer_id from public.app_users where id=${literal(user.id)}`)[0];
  assert.deepEqual(actual, { company_id: companyId, role, is_active: active, dealer_id: dealerId });
  user.companyId = companyId;
  user.dealerId = dealerId;
  save();
  return signedIn;
}

await account("owner_a", "owner", "A");
await account("owner_b", "owner", "B");
for (const companyKey of ["A", "B"]) {
  const companyId = state.companies[companyKey];
  const owner = state.users[`owner_${companyKey.toLowerCase()}`];
  for (const dealerKey of companyKey === "A" ? ["A1", "A2"] : ["B1"]) {
    const existingDealer = localRows(`select id from public.dealers where company_id=${literal(companyId)} and dealer_code=${literal(`ACCEPTANCE-${dealerKey}`)}`)[0];
    const dealerId = state.dealers[dealerKey] ??= existingDealer?.id ?? randomUUID();
    save();
    localSql(`insert into public.dealers(id,company_id,dealer_code,dealer_name)
      values(${literal(dealerId)},${literal(companyId)},${literal(`ACCEPTANCE-${dealerKey}`)},${literal(`[ACCEPTANCE] Dealer ${dealerKey}`)}) on conflict(id) do nothing;`);
  }
  const existingPlan = localRows("select id from public.subscription_plans where plan_name='[ACCEPTANCE] Synthetic plan'")[0];
  const planId = state.masters.planId ??= existingPlan?.id ?? randomUUID();
  save();
  localSql(`insert into public.subscription_plans(id,plan_name,plan_type,monthly_price,annual_price,module_limits_json,feature_limits_json,is_active)
    values(${literal(planId)},'[ACCEPTANCE] Synthetic plan','enterprise',0,0,'{}','{}',true) on conflict(id) do nothing;
    insert into public.company_subscriptions(company_id,plan_id,status,billing_cycle,started_at,expires_at)
    select ${literal(companyId)},${literal(planId)},'active','manual',now(),now()+interval '30 days'
    where not exists(select 1 from public.company_subscriptions where company_id=${literal(companyId)});
    update public.feature_flags set is_enabled=true,enabled_by=${literal(owner.id)},enabled_at=now() where company_id=${literal(companyId)};
  `);
  const customerId = state.masters[`customer${companyKey}`] ??= randomUUID();
  const profileId = state.masters[`profile${companyKey}`] ??= randomUUID();
  const vendorId = state.masters[`vendor${companyKey}`] ??= randomUUID();
  save();
  localSql(`insert into public.customers(id,company_id,customer_name,state,billing_address,created_by)
    values(${literal(customerId)},${literal(companyId)},${literal(`[ACCEPTANCE] Customer ${companyKey}`)},'Maharashtra','Synthetic acceptance address',${literal(owner.id)}) on conflict(id) do nothing;
    insert into public.aluminium_profiles(id,company_id,profile_code,profile_name,section_weight_kg_per_m,alloy,temper,billet_diameter_required_inch,created_by)
    values(${literal(profileId)},${literal(companyId)},${literal(`ACCEPTANCE-${companyKey}`)},'Synthetic 6063 T5 profile',1,'6063','T5',7,${literal(owner.id)}) on conflict(id) do nothing;
    insert into public.vendors(id,company_id,vendor_name,vendor_type,created_by)
    values(${literal(vendorId)},${literal(companyId)},${literal(`[ACCEPTANCE] Vendor ${companyKey}`)},'other',${literal(owner.id)}) on conflict(id) do nothing;
  `);
  save();
}
for (const role of ["admin", "sales_manager", "sales", "production_manager", "production", "dispatch_manager", "dispatch", "accounts", "quality", "viewer", "factory_manager", "inventory_manager"]) {
  await account(`${role}_a`, role, "A");
}
await account("dealer_admin_a1", "dealer_admin", "A", "A1");
await account("dealer_staff_a1", "dealer_staff", "A", "A1");
await account("dealer_admin_a2", "dealer_admin", "A", "A2");
await account("dealer_admin_b1", "dealer_admin", "B", "B1");
await account("suspended_a", "viewer", "A", null, false);
state.status = "seeded";
save();
console.log(JSON.stringify({ status: state.status, project: state.project, real_auth_accounts: Object.keys(state.users).length,
  companies: Object.keys(state.companies).length, dealers: Object.keys(state.dealers).length,
  credentials: "saved privately; not printed", synthetic_business_fixtures: true }, null, 2));
