import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { chromium } from "@playwright/test";
import { createServerClient } from "@supabase/ssr";
import { createClient } from "@supabase/supabase-js";

const project = "eos-fs-access-evidence";
const url = new URL(process.env.FS_ACCESS_LOCAL_URL ?? "http://invalid");
const appUrl = new URL(process.env.FS_ACCESS_APP_URL ?? "http://invalid");
const anonKey = process.env.FS_ACCESS_LOCAL_ANON;
const serviceKey = process.env.FS_ACCESS_LOCAL_SERVICE;
const docker = process.env.FS_REPLAY_DOCKER_BIN ?? "docker";
const container = `supabase_db_${project}`;
const local = value => value.protocol === "http:" && value.hostname === "127.0.0.1" && value.port
  && value.pathname === "/" && !value.username && !value.password && !value.search && !value.hash;
assert.ok(local(url) && local(appUrl) && anonKey && serviceKey, "Use only isolated local evidence services");
const label = spawnSync(docker, ["inspect", "--format", '{{index .Config.Labels "com.supabase.cli.project"}}', container], {
  encoding: "utf8", windowsHide: true,
});
assert.equal(label.stdout?.trim(), project);
const sql = input => {
  const result = spawnSync(docker, ["exec", "-i", container, "psql", "-X", "-qAt", "-v", "ON_ERROR_STOP=1", "-U", "postgres"], {
    input, encoding: "utf8", timeout: 60_000, maxBuffer: 8 * 1024 * 1024, windowsHide: true,
  });
  if (result.status !== 0) throw Error(result.stderr || "Local evidence SQL failed");
  return result.stdout.trim();
};
const literal = value => "'"+String(value).replaceAll("'","''")+"'";
const options = { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } };
const admin = createClient(url.origin, serviceKey, options);
const anon = createClient(url.origin, anonKey, options);
const company = randomUUID();
const foreignCompany = randomUUID();
const suffix = company.slice(0, 6);
const password = `Evidence-Only-${randomUUID()}`;
const people = [
  { role: "owner", name: "Priya Shah", company },
  { role: "admin", name: "Kunal Joshi", company },
  { role: "viewer", name: "Nisha Patel", company },
  { role: "sales", name: "Dev Mehta", company },
  { role: "viewer", name: "Asha Rao", company: foreignCompany },
  { role: "accounts", name: "Isha Desai", company },
];
for (const person of people) {
  person.email = `${person.name.toLowerCase().replaceAll(" ", ".")}.${suffix}@example.test`;
  const created = await admin.auth.admin.createUser({ email: person.email, password, email_confirm: true });
  assert.ifError(created.error);
  person.id = created.data.user.id;
}
sql(`begin; set local session_replication_role=replica;
insert into public.companies(id,name) values('${company}','ExtrusionOS Access Pilot'),('${foreignCompany}','Isolation Fixture');
insert into public.app_users(id,company_id,email,full_name,role,is_active)
  values ${people.map(p=>`('${p.id}','${p.company}',${literal(p.email)},${literal(p.name)},${literal(p.role)},true)`).join(",")}
  on conflict(id) do update set company_id=excluded.company_id,email=excluded.email,full_name=excluded.full_name,
    role=excluded.role,is_active=true,status='active';
commit;`);

function totp(secret) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = 0, buffer = 0;
  const bytes = [];
  for (const char of secret.toUpperCase().replace(/=+$/, "")) {
    const digit = alphabet.indexOf(char);
    assert.ok(digit >= 0, "Invalid authenticator seed format");
    buffer = (buffer << 5) | digit;
    bits += 5;
    if (bits >= 8) { bits -= 8; bytes.push((buffer >>> bits) & 255); }
  }
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)));
  const digest = createHmac("sha1", Buffer.from(bytes)).update(counter).digest();
  const number = digest.readUInt32BE(digest.at(-1) & 15) & 0x7fffffff;
  return String(number % 1_000_000).padStart(6, "0");
}

async function signIn(person) {
  const client = createClient(url.origin, anonKey, options);
  const session = await client.auth.signInWithPassword({ email: person.email, password });
  assert.ifError(session.error);
  assert.equal(session.data.user?.id, person.id);
  return client;
}

async function enroll(client) {
  const factor = await client.auth.mfa.enroll({ factorType: "totp" });
  assert.ifError(factor.error);
  const verified = await client.auth.mfa.challengeAndVerify({ factorId: factor.data.id, code: totp(factor.data.totp.secret) });
  assert.ifError(verified.error);
  assert.equal(verified.data.user.id, (await client.auth.getUser()).data.user.id);
}

async function call(client, name, args) {
  const { data, error } = await client.rpc(name, args);
  assert.ifError(error);
  return data;
}

const [owner, second, staff, maker, foreign, accounts] = people;
const [ownerAal1, adminClient, staffA, staffB, salesClient, foreignClient, accountsClient] = await Promise.all([
  signIn(owner), signIn(second), signIn(staff), signIn(staff), signIn(maker), signIn(foreign), signIn(accounts),
]);
assert.equal(await call(ownerAal1, "get_staff_session_status"), "mfa_required");
assert.ok((await ownerAal1.from("app_users").select("id").limit(1)).error);
assert.equal(await call(staffA, "get_staff_session_status"), "active");
await enroll(adminClient);
assert.equal(await call(adminClient, "get_staff_session_status"), "active");
assert.equal(await call(accountsClient, "get_staff_session_status"), "mfa_required");
await enroll(accountsClient);
assert.equal(await call(accountsClient, "get_staff_session_status"), "active");

const evidenceRoot = new URL("../docs/evidence/FS_ACCESS_APPROVALS_AUDIT/", import.meta.url);
mkdirSync(evidenceRoot, { recursive: true });
const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1440, height: 1040 }, acceptDownloads: true });
const page = await ctx.newPage();
const browserErrors = [];
page.on("console", message => { if (message.type() === "error") browserErrors.push(message.text().slice(0, 160)); });
page.on("pageerror", error => browserErrors.push(error.message.slice(0, 160)));
const receipt = { local_supabase: true, role_checks: [], browser_checks: [], screenshots: [] };
const screenshots = new Map();
async function screenshot(name) {
  screenshots.set(name, await page.screenshot({ fullPage: false, animations: "disabled" }));
  receipt.screenshots.push(name);
}

try {
  const initial = await page.goto(new URL("/login", appUrl).href);
  const scriptPolicy = initial.headers()["content-security-policy"];
  const nonce = scriptPolicy.match(/'nonce-([^']+)'/)?.[1];
  assert.ok(nonce);
  assert.ok(await page.locator("script").evaluateAll((scripts, expected) => {
    const bootstrap = scripts.filter(script => !script.src && script.textContent.trim());
    return bootstrap.length > 0 && bootstrap.every(script => script.nonce === expected);
  }, nonce));
  const fresh = await ctx.request.get(new URL("/login", appUrl).href);
  assert.ok(!fresh.headers()["content-security-policy"].includes(`nonce-${nonce}`));
  const crossOrigin = await ctx.request.post(new URL("/api/access/invites", appUrl).href, {
    headers: { Origin: "https://another.example.test", "Sec-Fetch-Site": "cross-site" }, data: {},
  });
  assert.equal(crossOrigin.status(), 403);
  await page.waitForLoadState("networkidle");

  await page.getByLabel("Username or email", { exact: true }).fill(owner.email);
  await page.getByLabel("Password", { exact: true }).fill("Incorrect acceptance credential");
  await page.getByRole("button", { name: "Login", exact: true }).click();
  await page.getByText("Username, email or password is incorrect.", { exact: true }).waitFor();
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Login", exact: true }).click();
  await page.getByRole("heading", { name: "Verify staff access" }).waitFor({ timeout: 60_000 });
  await screenshot("01-authenticator-required.png");
  await page.getByRole("button", { name: "Set up an authenticator" }).click();
  await page.locator("main code").waitFor({ timeout: 15_000 });
  await page.getByLabel("Authenticator code").fill(totp((await page.locator("main code").textContent()).trim()));
  await page.getByRole("button", { name: "Verify and continue" }).click();
  await page.waitForURL(/\/dashboard(?:[/?]|$)/, { timeout: 60_000 });
  receipt.browser_checks.push("AAL1 routed to authenticator setup, real TOTP verified, dashboard opened, unique CSP nonce applied");

  const authCookies = await ctx.cookies();
  const ownerClient = createServerClient(url.origin, anonKey, {
    cookies: { getAll: () => authCookies, setAll: () => undefined },
  });
  assert.equal(await call(ownerClient, "get_staff_session_status"), "active");
  assert.ok((await call(ownerClient, "list_staff_devices", { p_user_id: staff.id })).length >= 2);
  assert.ok((await salesClient.rpc("list_staff_devices", { p_user_id: staff.id })).error);
  assert.ok((await ownerClient.rpc("list_staff_devices", { p_user_id: foreign.id })).error);
  assert.ok((await anon.rpc("list_staff_devices", { p_user_id: staff.id })).error);
  receipt.role_checks.push("AAL1 Data API refused, AAL2 accepted, cross-tenant and anonymous devices refused");

  await page.goto(new URL("/settings/access", appUrl).href, { timeout: 60_000 });
  await page.getByRole("heading", { name: "Users & Roles" }).waitFor();
  const staffRow = page.getByRole("row").filter({ hasText: staff.name });
  await staffRow.getByRole("button", { name: "Devices" }).click();
  const devices = page.getByRole("dialog");
  await devices.getByRole("list", { name: "Active devices" }).waitFor();
  await devices.getByLabel("Reason", { exact: true }).fill("Acceptance drill for a staff device replacement");
  await devices.getByRole("button", { name: "Sign out all devices", exact: true }).click();
  await devices.getByRole("status").filter({ hasText: "Sessions signed out" }).waitFor();
  assert.equal(await call(staffA, "get_staff_session_status"), "revoked");
  assert.equal(await call(staffB, "get_staff_session_status"), "revoked");
  assert.ok((await staffA.from("orders").select("id").limit(1)).error);
  await devices.getByText("History", { exact: true }).click();
  await devices.getByText("Staff sessions revoked", { exact: false }).waitFor();
  await screenshot("02-device-revocation-and-history.png");
  receipt.browser_checks.push("Two live device sessions revoked in Users & Roles, both old JWTs denied, actor shown in History");
  await page.keyboard.press("Escape");
  const expiredSession = await signIn(staff);
  const staffJwt = (await expiredSession.auth.getSession()).data.session.access_token;
  const sessionId = JSON.parse(Buffer.from(staffJwt.split(".")[1], "base64url")).session_id;
  sql(`update auth.sessions set created_at=now()-interval '25 hours' where id=${literal(sessionId)};`);
  assert.equal(await call(expiredSession, "get_staff_session_status"), "expired");
  assert.ok((await expiredSession.from("orders").select("id").limit(1)).error);
  receipt.role_checks.push("Cross-site mutation refused and an access token past the maximum session age denied");

  const review = await call(ownerClient, "get_staff_access_review_page", { p_page: 1 });
  assert.equal(review.user_count, 5);
  await page.goto(new URL("/settings/access/review", appUrl).href, { timeout: 60_000 });
  await page.getByRole("checkbox").check();
  await page.getByLabel("Review note").fill("Quarterly access review for the local acceptance roster");
  await page.getByRole("button", { name: "Sign quarterly access review" }).click();
  await page.getByRole("status").filter({ hasText: "Access review signed" }).waitFor();
  await screenshot("03-quarterly-review-signed.png");
  receipt.browser_checks.push("Owner signed the exact roster and invitation snapshot");

  const reason = "Signed-in acceptance fixture for paired approval";
  const rule = await call(ownerClient, "fs_authority", { p_command: "save_rule", p_payload: {
    transaction_type: "quote", min_amount: 0, max_amount: null, approver_roles: ["owner"],
    second_approver_from: 10000, second_approver_roles: ["admin"], reason,
  } });
  assert.ok(rule.id);
  await page.goto(new URL("/settings/authority", appUrl).href, { timeout: 60_000 });
  await page.getByRole("cell").filter({ hasText: reason }).first().waitFor();
  await screenshot("04-approval-authority.png");

  if (process.argv.includes("--core-only")) {
    console.log(JSON.stringify(receipt, null, 2));
  } else {
    const [customer, profile, quote] = Array.from({ length: 3 }, () => randomUUID());
    const quoteNumber = `QT-ACCESS-${suffix.toUpperCase()}`;
    sql(`begin; set local session_replication_role=replica;
      insert into public.customers(id,company_id,customer_name) values('${customer}','${company}','Acceptance Customer');
      insert into public.aluminium_profiles(id,company_id,profile_code,profile_name,section_weight_kg_per_m)
        values('${profile}','${company}',${literal("AC-" + suffix)},'Acceptance Section',0.83);
      insert into public.quotes(id,company_id,quote_number,customer_id,quote_date,status,grand_total,created_by,gst_percent,
        subtotal,total_before_gst,gst_amount,total_margin_amount,estimated_profit_amount,estimated_profit_percent,low_margin_approval_required)
        values('${quote}','${company}',${literal(quoteNumber)},'${customer}',current_date,'internal_review',13500,'${maker.id}',
          0,13500,13500,0,2025,2025,15,false);
      insert into public.quote_items(company_id,quote_id,profile_id,quantity_pieces,length_per_piece_m,section_weight_kg_per_m,
        costing_complete,line_total_before_gst,line_subtotal,estimated_profit_amount,gst_percent,approval_required,
        total_meters,total_weight_kg)
        values('${company}','${quote}','${profile}',10,6,0.83,true,13500,13500,2025,0,false,60,49.8);
      commit;`);
    async function inboxItem(client) {
      const result = await call(client, "approval_inbox_command", { p_command: "inbox.list", p_payload: { type: "quote", page: 1 } });
      return result.rows.find(item => item.source_id === quote);
    }
    const decision = item => ({ p_command: "inbox.decide", p_payload: {
      source_type: "quote", source_id: quote, version: item.version, decision: "approve", request_id: randomUUID(),
    } });
    const firstDecision = decision(await inboxItem(ownerClient));
    sql(`begin; set local session_replication_role=replica; update public.quote_items
      set line_total_before_gst=14200 where quote_id='${quote}'; commit;`);
    assert.match((await ownerClient.rpc("approval_inbox_command", firstDecision)).error?.message ?? "", /Quote costing changed/);
    sql(`begin; set local session_replication_role=replica; update public.quote_items
      set line_total_before_gst=13500 where quote_id='${quote}'; commit;`);
    const first = await call(ownerClient, "approval_inbox_command", firstDecision);
    assert.equal(first.applied, false);
    assert.equal((await call(ownerClient, "approval_inbox_command", firstDecision)).replayed, true);
    const pending = await inboxItem(adminClient);
    assert.equal(pending.first_approver, owner.name);
    assert.ok((await ownerClient.rpc("approval_inbox_command", decision(pending))).error);
    await page.goto(new URL("/tasks/approvals?type=quote", appUrl).href, { timeout: 60_000 });
    await page.getByText(`First approved by ${owner.name}. Awaiting a second approver.`, { exact: true }).waitFor();
    await screenshot("05-approval-awaiting-second-person.png");
    assert.equal((await call(adminClient, "approval_inbox_command", decision(pending))).applied, true);
    assert.equal(await inboxItem(ownerClient), undefined);
    assert.equal(sql(`select status from public.quotes where id='${quote}' and grand_total=13500;`), "approved_for_sending");

    const history = await call(ownerClient, "get_record_history", { p_type: "quotes", p_id: quote, p_page: 1 });
    assert.ok(history.rows.some(item => item.action_type === "authority_first_approval" && item.actor_name === owner.name));
    assert.ok(history.rows.some(item => item.action_type === "authority_approved" && item.actor_name === second.name));
    assert.ok(history.rows.flatMap(item => item.changes).some(change => change.field === "grand_total" || change.field === "amount"));
    const salesHistory = await call(salesClient, "get_record_history", { p_type: "quotes", p_id: quote, p_page: 1 });
    assert.ok(salesHistory.rows.length);
    assert.ok(salesHistory.rows.flatMap(item => item.changes).every(change => !["grand_total", "amount"].includes(change.field)));
    assert.deepEqual((await call(foreignClient, "get_record_history", { p_type: "quotes", p_id: quote, p_page: 1 })).rows, []);
    await page.goto(new URL(`/quotes/${quote}`, appUrl).href, { timeout: 60_000 });
    await page.getByText("History", { exact: true }).first().click();
    await page.getByText("Approval completed", { exact: false }).first().waitFor();
    await screenshot("06-quotation-approval-history.png");
    receipt.browser_checks.push("Quotation held after first decision and released by a different role, both names appear on its record");
    receipt.role_checks.push("Changed costing, same-person second approval, other-tenant history and sensitive sales history fields refused");

    const exceptionQuote = randomUUID();
    const exceptionNumber = "QT-EXCEPTION-" + suffix.toUpperCase();
    sql(`begin; set local session_replication_role=replica;
      insert into public.quotes(id,company_id,quote_number,customer_id,quote_date,status,grand_total,created_by,
        gst_percent,subtotal,total_before_gst,gst_amount,total_margin_amount,estimated_profit_amount,estimated_profit_percent,low_margin_approval_required)
      values('${exceptionQuote}','${company}',${literal(exceptionNumber)},'${customer}',current_date,'internal_review',13500,
        '${maker.id}',0,13500,13500,0,675,675,5,true);
      insert into public.quote_items(company_id,quote_id,profile_id,quantity_pieces,length_per_piece_m,section_weight_kg_per_m,
        costing_complete,line_total_before_gst,line_subtotal,estimated_profit_amount,gst_percent,approval_required,
        total_meters,total_weight_kg,minimum_margin_percent)
      values('${company}','${exceptionQuote}','${profile}',10,6,0.83,true,13500,13500,675,0,true,60,49.8,8);
      commit;`);
    await call(ownerClient, "fs_authority", { p_command: "save_rule", p_payload: {
      transaction_type: "low_margin_quote", min_amount: 0, max_amount: null, approver_roles: ["owner"],
      second_approver_from: 10000, second_approver_roles: ["admin"], reason,
    } });
    const exception = (client, command, payload) => call(client, "exception_command", { p_command: command, p_payload: payload });
    await exception(ownerClient, "policy.set", {
      exception_type: "low_margin_quote", is_active: true, approver_roles: ["owner", "admin"],
      validity_hours: 24, max_shortfall_points: 5,
    });
    const exceptionRequest = randomUUID();
    await exception(salesClient, "request.create", {
      id: exceptionRequest, exception_type: "low_margin_quote", entity_id: exceptionQuote,
      reason: "Acceptance order meets the documented exception limit",
    });
    const exceptionQueue = await exception(adminClient, "request.list", { view: "to_decide", page: 1 });
    const exceptionItem = exceptionQueue.rows.find(row => row.id === exceptionRequest);
    assert.ok(exceptionItem);
    const exceptionDecision = { id: exceptionRequest, decision: "approve", version: exceptionItem.version };
    const releaseExceptionQuote = () => salesClient.from("quotes").update({ status: "approved_for_sending" })
      .eq("id", exceptionQuote).select("status").single();
    assert.ok((await releaseExceptionQuote()).error);
    await page.goto(new URL("/tasks/approvals#exceptions", appUrl).href, { timeout: 60_000 });
    const exceptionRow = page.locator("#exceptions li").filter({ hasText: exceptionNumber });
    await exceptionRow.getByRole("button", { name: "Approve", exact: true }).click();
    await exceptionRow.getByRole("status").filter({ hasText: "First approval recorded" }).waitFor();
    assert.equal(sql(`select status from public.exception_requests where id='${exceptionRequest}';`), "pending");
    assert.ok((await releaseExceptionQuote()).error);
    assert.match((await ownerClient.rpc("exception_command", { p_command: "request.decide", p_payload: exceptionDecision })).error?.message ?? "", /different person/);
    assert.equal((await exception(adminClient, "request.decide", exceptionDecision)).status, "approved");
    const releasedExceptionQuote = await releaseExceptionQuote();
    assert.ifError(releasedExceptionQuote.error);
    assert.equal(releasedExceptionQuote.data?.status, "approved_for_sending");
    assert.equal(sql(`select count(*) from public.authority_approvals where source_id='${exceptionQuote}' and completes;`), "1");
    receipt.browser_checks.push("Low-margin exception showed the pending first decision in the approval inbox");
    receipt.role_checks.push("Low-margin exception refused unreleased and repeated first approvals, then let sales release the exact quote after an admin approved");

    for (const transaction_type of ["purchase_order", "credit_limit_override", "expense"]) {
      await call(ownerClient, "fs_authority", { p_command: "save_rule", p_payload: {
        transaction_type, min_amount: 0, max_amount: null, approver_roles: ["owner"],
        second_approver_from: 10000, second_approver_roles: [transaction_type === "credit_limit_override" ? "accounts" : "admin"],
        reason: "Two approvers for local financial authority",
      } });
    }
    const [vendor, purchase, creditOrder, hold, expense] = Array.from({ length: 5 }, () => randomUUID());
    sql(`begin; set local session_replication_role=replica;
      insert into public.vendors(id,company_id,vendor_name,vendor_type)
      values('${vendor}','${company}','Acceptance Metal Supplier','aluminum_billets');
      insert into public.purchase_orders(id,company_id,vendor_id,vendor_name_snapshot,po_number,order_date,
        idempotency_key,request_hash,created_by,updated_by)
      values('${purchase}','${company}','${vendor}','Acceptance Metal Supplier',${literal("PO-ACCESS-"+suffix)},current_date,
        '${randomUUID()}','local-fixture','${maker.id}','${maker.id}');
      insert into public.purchase_order_lines(company_id,purchase_order_id,line_number,description,specification,unit,ordered_quantity,unit_rate,gst_percent)
      values('${company}','${purchase}',1,'Aluminium billets','6063 152 mm','kg',10,1000,18);
      insert into public.orders(id,company_id,order_number,customer_id,order_date,created_by)
      values('${creditOrder}','${company}',${literal("ORD-CREDIT-"+suffix)},'${customer}',current_date,'${maker.id}');
      insert into public.order_credit_holds(id,company_id,order_id,customer_id,reasons,exposure,credit_limit,overdue_beyond_grace,requested_by)
      values('${hold}','${company}','${creditOrder}','${customer}',array['Above credit limit'],15000,10000,0,'${maker.id}');
      insert into public.expense_ledger(id,company_id,expense_number,expense_category,description,quantity,rate,
        base_amount,total_amount,approval_status,created_by)
      values('${expense}','${company}',${literal("EXP-ACCESS-"+suffix)},'die_purchase','Acceptance sample die',1,15000,
        15000,15000,'draft','${maker.id}');
      commit;`);
    const issue = { p_command: "order.issue", p_payload: { purchase_order_id: purchase } };
    assert.equal((await call(ownerClient, "purchase_lifecycle_command", issue)).kind, "order_approval_pending");
    assert.equal(sql(`select status from public.purchase_orders where id='${purchase}';`), "draft");
    assert.ok((await ownerClient.rpc("purchase_lifecycle_command", issue)).error);
    assert.equal((await call(adminClient, "purchase_lifecycle_command", issue)).kind, "order_issued");
    const decideCredit = { p_command: "decide", p_payload: { hold_id: hold, decision: "approve" } };
    assert.equal((await call(ownerClient, "ap_credit", decideCredit)).authority_pending, true);
    assert.equal(sql(`select status from public.order_credit_holds where id='${hold}';`), "held");
    assert.ok((await ownerClient.rpc("ap_credit", decideCredit)).error);
    assert.ok((await adminClient.rpc("ap_credit", decideCredit)).error);
    assert.equal((await call(accountsClient, "ap_credit", decideCredit)).status, "approved");
    assert.equal(sql(`select count(*) from public.authority_approvals where company_id='${company}' and completes
      and transaction_type in ('purchase_order','credit_limit_override');`), "2");
    receipt.role_checks.push("Purchase issue and credit override held after the first decision and completed once by a second role");

    const day = sql("select private.business_today();");
    const delegation = await call(ownerClient, "fs_authority", { p_command: "delegate", p_payload: {
      from_user: owner.id, to_user: accounts.id, starts_on: day, ends_on: day,
      transaction_types: ["purchase_order"], reason: "Local evidence of one-day purchase approval delegation",
    } });
    const delegatedPurchase = randomUUID();
    sql(`begin; set local session_replication_role=replica;
      insert into public.purchase_orders(id,company_id,vendor_id,vendor_name_snapshot,po_number,order_date,
        idempotency_key,request_hash,created_by,updated_by)
      values('${delegatedPurchase}','${company}','${vendor}','Acceptance Metal Supplier',${literal("PO-LEAVE-"+suffix)},current_date,
        '${randomUUID()}','local-delegated-fixture','${maker.id}','${maker.id}');
      insert into public.purchase_order_lines(company_id,purchase_order_id,line_number,description,specification,unit,ordered_quantity,unit_rate,gst_percent)
      values('${company}','${delegatedPurchase}',1,'Aluminium billets','6063 152 mm','kg',1,1000,18);
      commit;`);
    const delegatedIssue = { p_command: "order.issue", p_payload: { purchase_order_id: delegatedPurchase } };
    assert.equal((await call(accountsClient, "purchase_lifecycle_command", delegatedIssue)).kind, "order_issued");
    assert.equal(sql(`select via_delegation from public.authority_approvals where source_id='${delegatedPurchase}' and completes;`), delegation.id);
    await call(ownerClient, "fs_authority", { p_command: "revoke_delegation", p_payload: { id: delegation.id } });
    const month = await call(ownerClient, "fs_authority", { p_command: "report", p_payload: { month: `${day.slice(0, 7)}-01` } });
    assert.ok(month.approvals.some(entry => entry.source_id === delegatedPurchase && entry.delegated));
    receipt.role_checks.push("Dated purchase delegation issued the order and appeared in the monthly authority report");

    const expenseTransition = action => ({ p_expense_id: expense, p_action: action, p_note: null });
    assert.equal((await call(ownerClient, "transition_expense_approval", expenseTransition("submit"))).approval_status, "pending_approval");
    const expenseFirst = await call(ownerClient, "transition_expense_approval", expenseTransition("approve"));
    assert.equal(expenseFirst.authority_pending, true);
    assert.equal(expenseFirst.approval_status, "pending_approval");
    assert.equal(sql(`select count(*) from public.audit_logs where entity_id='${expense}' and action='expense_approval_approve';`), "0");
    assert.equal((await call(adminClient, "transition_expense_approval", expenseTransition("approve"))).approval_status, "approved");
    assert.equal(sql(`select count(*) from public.audit_logs where entity_id='${expense}' and action='expense_approval_approve';`), "1");
    receipt.role_checks.push("Expense submission followed the configured rule and only completion generated the approved audit outcome");

    const factors = await admin.auth.admin.mfa.listFactors({ userId: second.id });
    assert.ifError(factors.error);
    assert.equal(factors.data.factors.length, 1);
    const reset = await call(ownerClient, "manage_staff_account_security", {
      p_user_id: second.id, p_action: "reset_mfa", p_reason: "Approved authenticator recovery acceptance drill",
    });
    assert.equal(reset.factors, 1);
    assert.ok(reset.sessions > 0);
    assert.equal(await call(adminClient, "get_staff_session_status"), "revoked");
    assert.equal(await call(await signIn(second), "get_staff_session_status"), "mfa_required");
    receipt.role_checks.push("Owner removed a verified factor and all sessions, next sign-in requires enrollment");

    await call(ownerClient, "ensure_staff_default_roles");
    const role = await ownerClient.from("roles").select("id").eq("company_id", company).eq("role_key", "viewer").single();
    assert.ifError(role.error);
    const inviteEmail = `invite.${suffix}@example.test`;
    const token = randomBytes(32).toString("base64url");
    const replacement = randomBytes(32).toString("base64url");
    const digest = value => createHash("sha256").update(value).digest("hex");
    const invite = await call(ownerClient, "create_staff_invitation", { p_payload: {
      full_name: "New Staff Fixture", email: inviteEmail, role_id: role.data.id,
      expires_in_days: 7, token_hash: digest(token),
    } });
    assert.ok(invite.id);
    assert.ok((await ownerClient.from("invitations").update({ status: "revoked" }).eq("id", invite.id)).error);
    const { error: invitationAuditError, data: invitationAudit } = await ownerClient.from("audit_logs_enterprise")
      .select("action_type").eq("entity_id", invite.id).eq("action_type", "invite_created").single();
    assert.ifError(invitationAuditError);
    assert.equal(invitationAudit.action_type, "invite_created");
    const rotated = await call(ownerClient, "manage_staff_invitation", {
      p_id: invite.id, p_action: "resend", p_reason: "Acceptance drill for replacing invitation credentials",
      p_token_hash: digest(replacement), p_expires_at: new Date(Date.now() + 7 * 86_400_000).toISOString(),
    });
    assert.equal(rotated.status, "pending");
    const accept = value => ctx.request.post(new URL("/api/access/invites/accept", appUrl).href,
      { data: { token: value, password } });
    assert.equal((await accept(token)).status(), 404);
    const accepted = await accept(replacement);
    assert.equal(accepted.status(), 200);
    assert.equal((await accepted.json()).ok, true);
    const joined = createClient(url.origin, anonKey, options);
    const signed = await joined.auth.signInWithPassword({ email: inviteEmail, password });
    assert.ifError(signed.error);
    assert.equal((await call(joined, "get_staff_session_profile")).role, "viewer");
    const updatedReview = await call(ownerClient, "get_staff_access_review_page", { p_page: 1 });
    assert.equal(updatedReview.user_count, 6);
    assert.notEqual(updatedReview.hash, review.hash);
    const accessAction = (action, newRole = null) => ({
      p_user_id: signed.data.user.id, p_action: action, p_role: newRole,
      p_reason: "Signed-in acceptance exercise for the staff account lifecycle",
    });
    assert.equal((await call(ownerClient, "manage_staff_access", accessAction("change_role", "quality"))).role, "quality");
    assert.equal((await call(ownerClient, "manage_staff_access", accessAction("deactivate"))).is_active, false);
    assert.equal(await call(joined, "get_staff_session_status"), "inactive");
    assert.equal((await call(ownerClient, "manage_staff_access", accessAction("reactivate"))).is_active, true);
    assert.equal(await call(joined, "get_staff_session_status"), "active");
    receipt.role_checks.push("Invite rotation rejected the old link, the new link activated staff, and role, deactivation and reactivation reached the real session");

    await page.goto(new URL("/settings/privacy", appUrl).href, { timeout: 60_000 });
    await page.getByLabel("Policy decision reference").fill("Acceptance fixture for the approved contact retention period");
    await page.getByRole("checkbox", { name: "Enable scheduled removal" }).check();
    await page.getByRole("button", { name: "Save retention policy" }).click();
    await page.getByRole("status").filter({ hasText: "Retention policy saved and audited" }).waitFor();
    await page.getByLabel("Verified email", { exact: true }).fill(staff.email);
    await page.getByLabel("Request reference", { exact: true }).fill("Fixture privacy request PR-001 verified locally");
    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: "Download contact records" }).click();
    const artifact = await download;
    const contacts = JSON.parse(readFileSync(await artifact.path(), "utf8"));
    assert.equal(contacts.staff.length, 1);
    assert.equal(contacts.staff[0].name, staff.name);
    assert.ok((await foreignClient.rpc("export_privacy_subject", { p_kind: "email", p_value: staff.email, p_reason: "Fixture forbidden without an owner role" })).error);
    await page.getByRole("status").filter({ hasText: "Export downloaded" }).waitFor();
    await screenshot("07-privacy-export.png");
    receipt.browser_checks.push("Owner saved policy and downloaded exactly the selected contact, privacy export refused for other roles");

    const [order, oldDispatch, newDispatch] = Array.from({ length: 3 }, () => randomUUID());
    sql(`begin; set local session_replication_role=replica;
      insert into public.orders(id,company_id,order_number,customer_id,order_date)
      values('${order}','${company}',${literal("ORD-ACCESS-"+suffix)},'${customer}',current_date-150);
      insert into public.dispatches(id,company_id,order_id,dispatch_date,delivery_status,delivered_at,driver_name,driver_phone)
      values('${oldDispatch}','${company}','${order}',current_date-120,'delivered',now()-interval '120 days','Driver Fixture One','9876502314'),
            ('${newDispatch}','${company}','${order}',current_date,'delivered',now(),'Driver Fixture Two','9876502315');
      commit;`);
    assert.equal(sql("select private.run_operational_privacy_retention();"), "1");
    assert.equal(sql(`select count(*) from public.dispatches where id='${oldDispatch}'
      and delivery_status='delivered' and driver_name is null and driver_phone is null;`), "1");
    assert.equal(sql(`select count(*) from public.dispatches where id='${newDispatch}' and driver_name='Driver Fixture Two';`), "1");
    assert.equal(sql("select private.run_operational_privacy_retention();"), "0");
    assert.equal(sql("select count(*) from cron.job where jobname='fs-operational-privacy-retention' and active;"), "1");
    receipt.role_checks.push("Scheduled contact policy removed only the expired driver data, retained delivery facts and was idempotent");

    const file = new Blob(["%PDF-1.4\nAcceptance document fixture\n%%EOF\n"], { type: "application/pdf" });
    for (const bucket of ["documents", "technical-drawings", "maintenance-bills"]) {
      const store = ownerClient.storage.from(bucket);
      const path = `${company}/fs-access/${randomUUID()}.pdf`;
      assert.ifError((await store.upload(path, file, { upsert: false })).error);
      const read = await store.download(path);
      assert.ifError(read.error);
      assert.equal(await read.data.text(), await file.text());
      for (const blocked of [ownerAal1, staffA, foreignClient, anon]) {
        assert.ok((await blocked.storage.from(bucket).download(path)).error);
      }
      assert.ifError((await store.remove([path])).error);
    }
    receipt.role_checks.push("Real Storage reads and writes passed in three private buckets, AAL1, revoked, foreign and anonymous reads refused");

    const signIns = await ownerClient.from("login_events").select("event_type").eq("user_id", owner.id);
    assert.ifError(signIns.error);
    assert.equal(signIns.data.filter(row => row.event_type === "login_failed").length, 1);
    assert.ok(signIns.data.some(row => row.event_type === "login_success"));
    for (const blocked of [ownerClient, adminClient, salesClient, foreignClient, anon]) {
      assert.ok((await blocked.from("login_events").insert({
        company_id: company, user_id: owner.id, event_type: "login_success",
      })).error);
      assert.ok((await blocked.rpc("record_staff_login_failure", {
        p_email: owner.email, p_ip: null, p_agent: null,
      })).error);
    }
    await page.goto(new URL("/settings/security", appUrl).href, { timeout: 60_000 });
    await page.getByRole("heading", { name: "Security Center" }).waitFor();
    await page.getByRole("row").filter({ hasText: owner.name }).locator('[data-status="login_failed"]').waitFor();
    await page.getByRole("row").filter({ hasText: owner.name }).locator('[data-status="login_success"]').first().waitFor();
    await screenshot("08-sign-in-audit.png");
    receipt.browser_checks.push("Owner saw the successful and failed sign-ins in Security Center");
    receipt.role_checks.push("Authenticated roles and anonymous requests could neither insert a sign-in event nor invoke the server-only failure recorder");
  }

  for (const [name, contents] of screenshots) writeFileSync(new URL(name, evidenceRoot), contents);
  writeFileSync(new URL("verification.json", evidenceRoot), JSON.stringify(receipt, null, 2) + "\n");
  console.log(JSON.stringify(receipt, null, 2));
} catch (error) {
  console.error("Browser location", new URL(page.url()).pathname);
  console.error("Browser errors", browserErrors.slice(-10));
  if (new URL(page.url()).pathname.startsWith("/settings/")) {
    console.error("Status or error", (await page.getByRole("alert").allTextContents()).slice(0, 3));
  }
  throw error;
} finally {
  await browser.close();
}
