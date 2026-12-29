// API routes and server actions run from their own source: who may use them, what they refuse, and exactly what they
// send to the database. Replaces tests that only looked for words in the files.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { before, test } from "node:test";
import { calls, given, has, jsonRequest, loadServerModules, person, queries } from "../scripts/lib/server-module-fixture.mjs";

let m;
const id = n => `a0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const me = person("owner"), owner = { session: me };
const sentMail = [];
globalThis.__sentInvites = sentMail;
before(async () => {
  const actions = name => `lib/actions/${name}.ts`;
  m = await loadServerModules({
    invites: "app/api/access/invites/route.ts", accept: "app/api/access/invites/accept/route.ts", leads: "app/api/crm/leads/route.ts", qr: "app/api/qr-codes/route.ts",
    payments: "app/api/payments/route.ts", dealerConvert: "app/api/dealer-orders/from-quote-order/route.ts", dealerCreate: "app/api/dealer-orders/route.ts",
    dealerStep: "app/api/dealer-orders/[id]/workflow/route.ts", dealerComment: "app/api/dealer-orders/[id]/comments/route.ts", receipt: "app/api/shipments/receipt/route.ts", dealerStock: "app/api/dealer-inventory/items/route.ts",
    quotes: actions("quotes-orders"), invoices: actions("invoices"), paymentActions: actions("payments"), production: actions("production"), dies: actions("die-actions"),
    credit: actions("credit-notes"), loads: actions("factory-loads"), profile: actions("profile-configuration"), notifications: actions("notifications"), finishing: actions("finishing"), security: actions("staff-security"),
  }, { "@/lib/communications/email": "export const sendInviteEmail=async mail=>{globalThis.__sentInvites.push(mail);return {status:'sent'}};" });
});
const post = async (route, body, extra) => { const reply = await m[route].POST(jsonRequest("/api", body), extra); return { status: reply.status, body: await reply.json() }; };
const rpcs = () => calls("rpc").filter(call => call.name !== "log_enterprise_audit_event");
const sent = name => { const call = rpcs().find(item => item.name === name); assert.ok(call, `${name} was called; saw ${rpcs().map(item => item.name)}`); return call.args; };
const wrote = () => calls("query").filter(call => call.chain.some(([method]) => ["insert", "update", "upsert", "delete"].includes(method)));
const refused = (result, words) => { assert.equal(result.success, false); assert.match(result.error, words); assert.equal(rpcs().length, 0, "nothing reached the database"); };

test("an invitation link goes out by email only, and its token is stored as a hash", async () => {
  given({ ...owner, rpc: { create_staff_invitation: { id: id(1), email: "new@test.invalid", full_name: "New Person", expires_at: "2027-01-01" } } });
  sentMail.length = 0;
  const body = { full_name: "New Person", email: "new@test.invalid", role_id: id(2) };
  const reply = await post("invites", body); assert.equal(reply.status, 200);
  const token = new URL(sentMail[0].inviteLink).searchParams.get("token");
  assert.ok(token.length > 30); assert.ok(!JSON.stringify(reply.body).includes(token), "the reply never carries the link");
  const payload = sent("create_staff_invitation").p_payload; assert.match(payload.token_hash, /^[0-9a-f]{64}$/); assert.ok(!JSON.stringify(payload).includes(token));
  assert.equal((await post("invites", { ...body, company_id: id(9) })).status, 400, "a company sent by the browser is refused");
  given({ session: person("sales") }); assert.equal((await post("invites", body)).status, 403); assert.equal(rpcs().length, 0);
});

const invite = (change = {}, role = {}) => ({ id: id(3), company_id: me.companyId, dealer_id: null, branch_id: null, full_name: "New Person", email: "new@test.invalid", status: "pending", expires_at: "2099-01-01T00:00:00Z", roles: { id: id(2), company_id: me.companyId, role_key: "sales", is_system: true, is_active: true, ...role }, ...change });
const acceptance = { token: "t".repeat(40), password: "Sample-Pass-1" };
const accept = (row, admin = {}, claim = { status: "accepted" }) => { given({ session: null, rows: { invitations: row ? [row] : [] }, rpc: { accept_invitation_credential_atomic: claim }, admin: { createUser: () => ({ data: { user: { id: id(4) } }, error: null }), ...admin } }); return post("accept", acceptance); };
const authCalls = name => calls("auth").filter(call => call.name === name);
test("only a pending, unexpired invitation with a standard role creates a login", async () => {
  assert.equal((await accept(invite())).status, 200); assert.equal(sent("accept_invitation_credential_atomic").target_user_id, id(4));
  for (const row of [null, invite({ status: "revoked" }), invite({ expires_at: "2020-01-01" }), invite({}, { is_system: false }), invite({}, { role_key: "made_up" }), invite({}, { is_active: false }), invite({}, { company_id: id(8) })]) {
    const reply = await accept(row); assert.ok([400, 404].includes(reply.status)); assert.equal(authCalls("createUser").length, 0, "no login is created");
  }
});
test("an existing account is never given a new password by an invitation", async () => {
  const reply = await accept(invite(), { createUser: () => ({ data: { user: null }, error: { message: "User already registered" } }) });
  assert.equal(reply.status, 409); assert.match(reply.body.error, /already exists/); assert.equal(authCalls("updateUserById").length, 0); assert.equal(rpcs().length, 0);
});
test("a login is removed again when the invitation was used or replaced meanwhile", async () => {
  for (const [status, code] of [["credential_changed", 409], ["already_accepted", 409], ["expired", 400], ["invalid_role", 400]]) {
    const reply = await accept(invite(), {}, { status }); assert.equal(reply.status, code); assert.deepEqual(authCalls("deleteUser")[0].args, [id(4)]);
  }
});

test("leads and QR labels take the company from the session, not from the browser", async () => {
  given({ ...owner, rows: { leads: [{ id: id(5) }] } });
  await post("leads", { lead_name: "Sample lead", lead_source: "call", customer_type: "dealer", company_id: id(9) });
  assert.equal(queries("leads")[0].chain[0][1].company_id, me.companyId);
  given({ ...owner }); const missing = await post("qr", { entity_type: "die", entity_id: id(6) }); assert.equal(missing.status, 404); assert.equal(queries("qr_codes").length, 0, "no label for a record that is not ours");
  given({ ...owner, rows: { dies: [{ id: id(6), die_number: "D-1" }], qr_codes: [{ id: id(7) }] } });
  assert.equal((await post("qr", { entity_type: "die", entity_id: id(6), company_id: id(9) })).status, 200);
  const row = queries("qr_codes")[0].chain[0][1]; assert.equal(row.company_id, me.companyId); assert.equal(row.created_by, me.userId); assert.ok(!row.qr_value.includes(me.companyId));
});

test("a receipt is recorded once through the locked command, by accounts roles only", async () => {
  const input = { invoice_id: id(1), payment_date: "2026-12-24", amount: 500, payment_method: "upi", idempotency_key: id(2) };
  const done = { payment_id: id(3), invoice_id: id(1), amount_paid: 500, balance_due: 0, invoice_status: "paid", idempotent_replay: false };
  given({ ...owner, rows: { invoices: [{ id: id(1) }] }, rpc: { record_payment_atomic: done, reverse_payment_atomic: done } });
  assert.deepEqual((await post("payments", input)).body, { payment: done });
  assert.equal(sent("record_payment_atomic").p_payment.idempotency_key, id(2)); assert.equal(wrote().length, 0, "no direct write to payments");
  assert.equal((await post("payments", { ...input, amount: -1 })).status, 400);
  assert.equal((await m.paymentActions.reversePaymentAction({ payment_id: id(3), reason: "Bounced cheque", idempotency_key: id(4) })).success, true); assert.equal(sent("reverse_payment_atomic").p_reason, "Bounced cheque");
  given({ ...owner }); refused(await m.paymentActions.recordPaymentAction(input), /Invoice not found/);
  given({ session: person("production") }); refused(await m.paymentActions.recordPaymentAction(input), /permission/); refused(await m.paymentActions.reversePaymentAction({ payment_id: id(3), reason: "Bounced cheque", idempotency_key: id(4) }), /permission/);
});

const order = { customer_id: id(1), quote_id: id(2), order_date: "2026-12-20", priority: "normal", current_stage: "dispatched", order_value: 1000 };
const stored = { id: id(3), order_number: "O-1", customer_id: id(1), quote_id: id(2), order_date: "2026-12-20", order_value: 1000, current_stage: "extruded", production_quantity_kg: 0, production_pieces: 0 };
const orderRows = (quote = "converted_to_order") => ({ customers: [{ id: id(1) }], orders_authorized: [stored], quotes_authorized: [{ id: id(2), customer_id: id(1), status: quote }] });
test("editing an order keeps its stage and refuses changes to what was agreed", async () => {
  given({ ...owner, rows: orderRows(), rpc: { save_order_atomic: id(3) } });
  const saved = await m.quotes.saveOrderAction({ ...order, editing_id: id(3), notes: "Call first" }); assert.equal(saved.success, true, saved.error);
  const payload = Object.values(sent("save_order_atomic")).find(value => value && typeof value === "object" && "current_stage" in value); assert.equal(payload.current_stage, "extruded", "the browser cannot move the stage"); assert.equal(payload.order_number, "O-1");
  for (const change of [{ customer_id: id(8) }, { quote_id: id(8) }, { order_value: 1 }, { order_date: "2026-12-21" }]) {
    given({ ...owner, rows: orderRows() }); refused(await m.quotes.saveOrderAction({ ...order, editing_id: id(3), ...change }), /fixed after order creation/);
  }
});
test("a blank production requirement goes back blank, not as zero, so staff who are not the owner can save", async () => {
  const blank = { production_profile_id: null, production_die_id: null, production_quantity_kg: null, production_pieces: null, billet_diameter_required_inch: null };
  given({ ...owner, rows: { ...orderRows(), orders_authorized: [{ ...stored, ...blank }] }, rpc: { save_order_atomic: id(3) } });
  const saved = await m.quotes.saveOrderAction({ ...order, production_profile_id: "", production_die_id: "", production_quantity_kg: "", production_pieces: "", billet_diameter_required_inch: "", editing_id: id(3) });
  assert.equal(saved.success, true, saved.error);
  const payload = Object.values(sent("save_order_atomic")).find(value => value && typeof value === "object" && "current_stage" in value);
  for (const field of Object.keys(blank)) assert.equal(payload[field], null, field);
  assert.equal("order_value" in payload, false, "the fixed price is hidden from production roles and is never sent back");
});
test("the order form only edits, and only beside a quote the customer approved", async () => {
  assert.equal(m.quotes.convertQuoteToOrderAction, undefined, "the first conversion action is gone; orders come from the dealer-aware command");
  given({ ...owner, rows: orderRows("customer_approved") }); refused(await m.quotes.saveOrderAction(order), /Create new orders from the approved quotation/);
  for (const status of ["draft", "sent", "approved_for_sending", "customer_rejected"]) {
    given({ ...owner, rows: orderRows(status) }); refused(await m.quotes.saveOrderAction({ ...order, editing_id: id(3) }), /Only customer-approved/);
  }
  given({ ...owner, rows: { ...orderRows(), orders_authorized: [] } }); refused(await m.quotes.saveOrderAction({ ...order, editing_id: id(3) }), /Order not found/);
});
test("a quote status cannot be set to converted by hand", async () => { given(owner); refused(await m.quotes.updateQuoteStatusAction(id(2), "converted_to_order"), /Invalid quote status/); });

test("returned or damaged dispatches cannot be invoiced", async () => {
  const input = { place_of_supply_state_code: "24", order_id: id(1), dispatch_id: id(2), invoice_date: "2026-12-24" };
  for (const delivery_status of ["returned", "damaged"]) {
    given({ ...owner, rows: { orders: [{ id: id(1), customer_id: id(3), current_stage: "dispatched" }], dispatches: [{ id: id(2), order_id: id(1), delivery_status }] } });
    refused(await m.invoices.saveInvoiceAction(input), /Returned or damaged/);
  }
  given({ ...owner, rows: { orders: [{ id: id(1) }], dispatches: [{ id: id(2), order_id: id(9), delivery_status: "delivered" }] } }); refused(await m.invoices.saveInvoiceAction(input), /does not belong/);
  given({ ...owner }); const withoutDispatch = { ...input, dispatch_id: undefined }; refused(await m.invoices.saveInvoiceAction(withoutDispatch), /dispatch|required|expected/i);
});

test("production status changes go through the checked command", async () => {
  given({ ...owner, rpc: { transition_production_job_atomic: id(1) } }); assert.equal((await m.production.updateProductionJobStatusAction(id(1), "in_progress")).success, true);
  assert.equal(sent("transition_production_job_atomic").p_status, "in_progress"); assert.equal(wrote().length, 0);
  given(owner); refused(await m.production.updateProductionJobStatusAction(id(1), "completed"), /actual output form/); refused(await m.production.updateProductionJobStatusAction(id(1), "flying"), /Invalid/);
  given({ session: person("accounts") }); refused(await m.production.updateProductionJobStatusAction(id(1), "in_progress"), /permission/);
});
test("a rejected finishing job is retried through its own command", async () => {
  const input = { rejected_job_id: id(1), planned_date: "2026-12-26", remarks: "Strip and recoat" };
  given({ ...owner, rpc: { retry_rejected_finishing_job_atomic: id(2) } }); assert.deepEqual(await m.finishing.retryRejectedFinishingJobAction(input), { success: true, jobId: id(2) });
  assert.equal(sent("retry_rejected_finishing_job_atomic").p_rejected_job_id, id(1)); given({ session: person("accounts") }); refused(await m.finishing.retryRejectedFinishingJobAction(input), /permission/);
});
test("die, profile, credit note, small load and routing changes check the role before the database", async () => {
  given({ session: person("dealer_staff", { dealerId: id(7) }) });
  refused(await m.dies.updateDieWithVersioning(id(1), {}), /permission/); refused(await m.dies.updateProfileWithVersioning(id(1), {}), /permission/); refused(await m.profile.replaceProfileRoutingAction(id(1), [{ stage_name: "Press", is_required: true }]), /permission/);
  refused(await m.credit.issueDispatchCreditNoteAction({ dispatch_id: id(1), reason: "Short length returned", idempotency_key: id(2) }), /permission/); refused(await m.loads.releaseFactoryLoadsAction({ queue_ids: [id(1)], mode: "consolidate", group_code: "G1" }), /Only an owner/);
  given(owner); refused(await m.dies.updateDieWithVersioning(id(1), {}), /./); refused(await m.loads.releaseFactoryLoadsAction({ queue_ids: [id(1)], mode: "override", reason: "x" }), /clear manager override reason/); refused(await m.loads.releaseFactoryLoadsAction({ queue_ids: [id(1)], mode: "consolidate" }), /group reference/);
  refused(await m.profile.replaceProfileRoutingAction(id(1), [{ stage_name: "Press", is_required: true }]), /not found/i);
  given({ ...owner, rows: { aluminium_profiles: [{ id: id(1) }] } }); assert.equal((await m.profile.replaceProfileRoutingAction(id(1), [{ stage_name: "Press", is_required: true }])).success, true); assert.equal(sent("replace_profile_routing_atomic").p_steps.length, 1); assert.equal(wrote().length, 0);
  given({ ...owner, rpc: { issue_dispatch_return_credit_note_atomic: id(3) } }); await m.credit.issueDispatchCreditNoteAction({ dispatch_id: id(1), reason: "Short length returned", idempotency_key: id(2) }); assert.equal(sent("issue_dispatch_return_credit_note_atomic").p_idempotency_key, id(2));
});
test("marking a notification read refreshes the badge", async () => {
  given(owner); assert.equal((await m.notifications.markNotificationReadAction(id(1))).success, true); assert.equal(sent("mark_notification_read").p_notification_id, id(1));
  assert.ok(calls("revalidatePath").some(call => call.args[0] === "/" && call.args[1] === "layout")); given(owner); refused(await m.notifications.markNotificationReadAction("not-an-id"), /valid notification/);
});

const dealer = person("dealer_admin", { dealerId: id(7) });
test("dealer orders are created and moved by checked commands, and a dealer stays inside their dealership", async () => {
  const items = [{ item_type: "profile", item_description: "Track", quantity: 5, unit: "pieces" }];
  given({ session: dealer, rpc: { create_dealer_order_atomic: { id: id(1) }, create_dealer_order_from_order_atomic: { id: id(2) } } });
  assert.equal((await post("dealerCreate", { items })).status, 200); assert.equal(sent("create_dealer_order_atomic").p_dealer_id, id(7)); assert.equal(wrote().length, 0);
  assert.equal((await post("dealerCreate", { items, dealer_id: id(8) })).status, 403); assert.equal((await post("dealerConvert", { order_id: id(3) })).status, 200); assert.ok(rpcs().every(call => call.as === "user"), "never the service key");
  const step = async status => { const reply = await m.dealerStep.PATCH(jsonRequest("/api", { status }, "PATCH"), { params: Promise.resolve({ id: id(1) }) }); return reply.status; };
  given({ session: dealer }); assert.equal(await step("accepted_by_factory"), 403); assert.equal(rpcs().length, 0);
  given({ ...owner, rpc: { transition_dealer_order_atomic: { id: id(1) } } }); assert.equal(await step("accepted_by_factory"), 200); assert.match(sent("transition_dealer_order_atomic").p_factory_committed_date, /^\d{4}-\d\d-\d\d$/);
  given({ ...owner, rpc: { transition_dealer_order_atomic: () => ({ data: null, error: { code: "23514", message: "Illegal dealer order transition" } }) } }); assert.equal(await step("accepted_by_factory"), 409);
});
test("a dealer cannot comment on another dealership's order or write factory-only notes", async () => {
  const comment = body => post("dealerComment", body, { params: Promise.resolve({ id: id(1) }) });
  given({ session: dealer, rows: { dealer_orders: [{ id: id(1), dealer_id: id(8) }] } }); assert.equal((await comment({ comment_text: "Hello" })).status, 403); assert.equal((await comment({ comment_text: "Hello", visibility: "factory_only" })).status, 403);
  given({ session: person("production") }); assert.equal((await comment({ comment_text: "Hello" })).status, 403); assert.equal(queries("dealer_order_comments").length, 0);
});
test("a delivery is received only when every shipment line is counted against the shipment", async () => {
  const line = (n, change = {}) => ({ shipmentItemId: id(n), expectedQuantity: 10, reportedReceivedQuantity: 9, inventoryItemId: id(n + 10), unit: "pieces", ...change });
  const rows = { shipments: [{ id: id(1), dealer_id: id(7), status: "in_transit" }], shipment_items: [2, 3].map(n => ({ id: id(n), expected_quantity: 10, inventory_item_id: id(n + 10), unit: "pieces" })) };
  const receive = (lines, data = rows) => { given({ session: dealer, rows: data, rpc: { submit_dealer_receipt_atomic: { ok: true } } }); return post("receipt", { dealer_id: id(7), shipment_id: id(1), lines }); };
  assert.equal((await receive([line(2), line(3)])).status, 200); assert.equal(sent("submit_dealer_receipt_atomic").p_lines.length, 2); assert.equal(wrote().length, 0);
  for (const lines of [[line(2)], [line(2), line(2)], [line(2), line(4)], [line(2, { expectedQuantity: 12 }), line(3)], [line(2, { unit: "kg" }), line(3)]]) { assert.equal((await receive(lines)).status, 400); assert.equal(rpcs().length, 0); }
  assert.equal((await receive([line(2), line(3)], { ...rows, shipments: [{ id: id(1), dealer_id: id(7), status: "received_confirmed" }] })).status, 409);
});
test("dealer stock entry accepts only an active profile of this company, for dealer users", async () => {
  const body = { request_id: id(1), profile_id: id(2), finish: "Mill", piece_length_m: 6, quantity_pieces: 10, total_weight_kg: 60 };
  given({ session: dealer, rpc: { record_dealer_stock: id(3) } }); assert.equal((await post("dealerStock", body)).status, 400); assert.ok(has(queries("aluminium_profiles")[0], "eq", "company_id", dealer.companyId)); assert.ok(has(queries("aluminium_profiles")[0], "eq", "is_active", true));
  given({ session: dealer, rows: { aluminium_profiles: [{ id: id(2), section_weight_kg_per_m: 1 }] }, rpc: { record_dealer_stock: id(3) } }); assert.equal((await post("dealerStock", body)).status, 200); assert.equal((await post("dealerStock", { ...body, total_weight_kg: 90 })).status, 400);
  given(owner); assert.equal((await post("dealerStock", body)).status, 403);
});

test("signing out is recorded and ends only this device's session", async () => {
  given({ ...owner, admin: { signOut: () => ({ error: null }) } }); assert.deepEqual(await m.security.signOutStaffAction(), { success: true });
  assert.deepEqual(sent("record_current_login_event"), { p_event_type: "logout" }); assert.deepEqual(calls("auth").find(call => call.name === "signOut").args, [{ scope: "local" }]);
});
test("the staging test run stops unless it is switched on, and never touches the app's own project", () => {
  const run = env => spawnSync(process.execPath, ["--no-warnings", "--experimental-strip-types", "scripts/run-staging-e2e.ts"], { encoding: "utf8", env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ...env } });
  const off = run({}); assert.equal(off.status, 1); assert.match(off.stderr, /GATE FAILED.*disabled/); assert.equal(run({ E2E_STAGING_ALLOW_SKIP: "true" }).status, 0);
  const on = { E2E_STAGING_ENABLED: "true", E2E_STAGING_MUTATION_CONFIRM: "seed-isolated-staging-fixtures", E2E_STAGING_BASE_URL: "https://staging.test", E2E_STAGING_SUPABASE_URL: "https://sampleref.supabase.co", E2E_STAGING_SUPABASE_SERVICE_ROLE_KEY: "sample", E2E_STAGING_PROJECT_REF: "sampleref", E2E_STAGING_PRIMARY_EMAIL: "a@test.invalid", E2E_STAGING_PRIMARY_PASSWORD: "x", E2E_STAGING_SECONDARY_EMAIL: "b@test.invalid", E2E_STAGING_SECONDARY_PASSWORD: "x" };
  const same = run({ ...on, NEXT_PUBLIC_SUPABASE_URL: "https://sampleref.supabase.co" }); assert.equal(same.status, 1); assert.match(same.stderr, /refusing to mutate/);
  const key = run({ ...on, SUPABASE_SERVICE_ROLE_KEY: "sample" }); assert.equal(key.status, 1); assert.match(key.stderr, /SUPABASE_SERVICE_ROLE_KEY/);
});
test("development and production builds use separate folders that git ignores", async () => {
  const folder = async mode => { const run = spawnSync(process.execPath, ["-e", `require('esbuild').build({entryPoints:['next.config.ts'],bundle:true,write:false,platform:'node',format:'cjs',tsconfigRaw:{}}).then(r=>{const m={exports:{}};new Function('module','exports','require','__dirname',r.outputFiles[0].text)(m,m.exports,require,process.cwd());const c=m.exports.default;console.log((typeof c==='function'?c():c).distDir)})`], { encoding: "utf8", env: { ...process.env, NODE_ENV: mode, NEXT_DIST_DIR: "" } }); assert.equal(run.status, 0, run.stderr); return run.stdout.trim(); };
  assert.equal(await folder("development"), ".next-dev"); assert.equal(await folder("production"), ".next");
  for (const built of [".next/x", ".next-dev/x"]) assert.equal(spawnSync("git", ["check-ignore", "-q", built]).status, 0);
});
