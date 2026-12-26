import assert from "node:assert/strict";
import test from "node:test";
import { createTradeFixture, GSTIN_RJ, ids } from "../scripts/lib/trade-fixture.mjs";

// The first day of a dealer: complete business details, at least one bank account and a confirmation come before any work.
let f, d, boss, staff;
const business = { legal_name: "Naya Traders Private Limited", trade_name: "Naya Traders", business_type: "private_limited", gst_registered: true, gstin: GSTIN_RJ, state_code: "08", contact_person: "Neha", phone: "+91 98100 00033", email: "Office@Naya.invalid", address: "Shop 9, New Market", city: "Jaipur", pincode: "302001", terms: "Payment in 30 days" };
const bank = { account_name: "Naya Traders Private Limited", bank_name: "Test Bank", branch: "MI Road", account_no: "0011 2233 4455", account_no_again: "001122334455", ifsc: "test0000001", account_type: "current" };
test.before(async () => { f = await createTradeFixture(); });
test.after(async () => { await f?.close(); });
test.beforeEach(async () => { await f.start(); d = await f.cmd("dealer.create", { name: "Naya Traders", code: "NT", site_name: "Main store" }); boss = await f.person("newowner", "dealer_admin", d.dealer_id); staff = await f.person("newstaff", "dealer_staff", d.dealer_id); });
test.afterEach(async () => { await f.rollback(); });
const refused = (promise, code, text) => assert.rejects(promise, e => { assert.equal(e.code, code, e.message); if (text) assert.match(e.message, text); return true; });
const state = (who = boss) => f.read("onboarding", {}, who), onboarded = async () => (await f.read("context", {}, boss)).unit.onboarded;

test("OU-B01 a new dealer can do nothing until its onboarding is complete, and then everything", async () => {
  assert.equal(await onboarded(), false); const work = [["customer.save", { name: "First Customer", phone: "9810000044", state_code: "08" }], ["vendor.save", { name: "Some Supplier" }], ["product.save", { profile_id: ids.profile2, hsn_code: "7604", gst_percent: 18 }], ["staff.assign", { user_id: staff, role: "storekeeper" }]];
  for (const [c, p] of work) await assert.rejects(f.cmd(c, p, boss), e => { assert.deepEqual([e.code, e.hint], ["23514", "onboarding"], `${c}: ${e.message}`); return true; });
  await refused(f.cmd("customer.save", { ...work[0][1], unit_id: d.id }, ids.owner), "23514", /Complete the business details/); await refused(f.asUser("select public.create_dealer_order_atomic($1,'normal','Shop 9, New Market',null,null,$2::jsonb)", [d.dealer_id, JSON.stringify([{ item_type: "profile", item_description: "Sliding track", quantity: 5, unit: "pieces" }])], boss), "23514", /business details/);
  await refused(f.asUser("insert into dealer_orders(company_id,dealer_id,order_number) values($1,$2,'X-1')", [ids.company, d.dealer_id], boss), "42501"); // FS-89: orders are placed through the command only
  await refused(f.cmd("onboarding.complete", { confirmed: true }, boss), "23514", /still missing/); assert.ok((await state()).missing.includes("bank") && (await state()).missing.includes("gstin") === false && (await state()).missing.includes("legal_name"));
  await f.cmd("onboarding.business", business, boss); assert.deepEqual((await state()).missing, ["bank"]); await refused(f.cmd("onboarding.complete", { confirmed: true }, boss), "23514");
  await f.cmd("bank.save", bank, boss); assert.deepEqual((await state()).missing, []); await refused(f.cmd("onboarding.complete", {}, boss), "22023", /Confirm/); await refused(f.cmd(...work[0], boss), "23514");
  await f.cmd("onboarding.complete", { confirmed: true }, boss); assert.equal(await onboarded(), true); for (const [c, p] of work) await f.cmd(c, p, boss);
  const told = await f.one("select * from notifications where notification_type='dealer_onboarded' and recipient_role='owner'"); assert.match(told.title, /Naya Traders has completed/); assert.equal(told.action_link, `/dealers/${d.id}`); assert.ok(await f.one("select 1 from audit_logs where action='trade_dealer.onboarded'"));
  const row = await f.one("select gst_number, city, pincode, contact_person from dealers where id=$1", [d.dealer_id]); assert.deepEqual(row, { gst_number: GSTIN_RJ, city: "Jaipur", pincode: "302001", contact_person: "Neha" });
});

test("OU-B02 business details are checked: GSTIN, state, PAN, phone, email, PIN code, and an unregistered dealer needs its PAN", async () => {
  const save = more => f.cmd("onboarding.business", { ...business, ...more }, boss);
  await refused(save({ gstin: "08AABCS1234K1ZA" }), "22023", /not valid/); await refused(save({ state_code: "07" }), "22023", /another state/); await refused(save({ pan: "AAAAA1111A" }), "22023", /does not match/); await refused(save({ gstin: "" }), "22023", /GSTIN is required/);
  await refused(save({ phone: "12345 67890 1" }), "22023"); await refused(save({ email: "nobody" }), "22023", /email/); await refused(save({ pincode: "012345" }), "22023", /PIN code/); await refused(save({ udyam_no: "UDYAM-RJ-17-00012X4" }), "22023", /Udyam/); await refused(save({ business_type: "shop" }), "22023");
  for (const k of ["legal_name", "contact_person", "phone", "email", "address", "city", "pincode"]) await refused(save({ [k]: " " }), "22023", /required/);
  await save(); const b = (await state()).business; assert.deepEqual([b.pan, b.phone, b.email], ["AABCS1234K", "9810000033", "office@naya.invalid"]);
  await refused(save({ gst_registered: false }), "22023", /PAN is required/); await save({ gst_registered: false, pan: "aabcs1234k" }); assert.deepEqual([(await state()).business.gstin, (await state()).business.pan], [null, "AABCS1234K"]);
});

test("OU-B03 several bank accounts: one main account, no twins, the last one stays, and bills print the chosen ones", async () => {
  await refused(f.cmd("bank.save", { ...bank, account_no_again: "1" }, boss), "22023", /not the same/); await refused(f.cmd("bank.save", { ...bank, ifsc: "TEST1000001" }, boss), "22023", /IFSC/); await refused(f.cmd("bank.save", { ...bank, upi_id: "nobank" }, boss), "22023", /UPI/);
  await f.cmd("onboarding.business", business, boss); const a = (await f.cmd("bank.save", bank, boss)).id; await refused(f.cmd("bank.save", bank, boss), "23505", /already recorded/);
  const b = (await f.cmd("bank.save", { ...bank, bank_name: "Second Bank", account_no: "777788889999", account_no_again: "777788889999", ifsc: "SECO0000009", upi_id: "naya@second" }, boss)).id, c = (await f.cmd("bank.save", { ...bank, bank_name: "Hidden Bank", account_no: "555566667777", account_no_again: "555566667777", account_type: "savings", show_on_documents: false }, boss)).id;
  const main = async () => (await state()).accounts.filter(x => x.is_primary).map(x => x.id); assert.deepEqual(await main(), [a]); await f.cmd("bank.primary", { id: b }, boss); assert.deepEqual(await main(), [b]); await f.cmd("onboarding.complete", { confirmed: true }, boss);
  const printed = (await f.read("context", {}, boss)).entity.bank_details.split("\n"); assert.equal(printed.length, 2); assert.match(printed[0], /^Second Bank.*777788889999.*SECO0000009.*naya@second/); assert.doesNotMatch(printed.join(), /Hidden/);
  await f.cmd("bank.remove", { id: b }, boss); assert.deepEqual(await main(), [a]); await f.cmd("bank.remove", { id: c }, boss); await refused(f.cmd("bank.remove", { id: a }, boss), "23514", /at least one/); assert.equal((await state()).accounts.length, 1);
});

test("OU-B04 only the dealer's owner and Omalco enter or see these details; another dealer and staff do not", async () => {
  await f.cmd("onboarding.business", business, boss); const a = (await f.cmd("bank.save", bank, boss)).id;
  const o = await f.cmd("dealer.create", { name: "Other Dealer", code: "OD", site_name: "Main store" }), other = await f.person("otherowner", "dealer_admin", o.dealer_id);
  await refused(f.read("onboarding", { unit_id: d.id }, other), "42501"); await refused(f.cmd("bank.primary", { id: a }, other), "42501"); await refused(f.cmd("bank.save", { ...bank, unit_id: d.id, account_no: "999999999", account_no_again: "999999999" }, other), "42501"); assert.deepEqual((await f.read("onboarding", {}, other)).accounts, []);
  await refused(f.cmd("bank.save", bank, staff), "42501"); assert.equal((await f.asUser("select 1 from trade_bank_accounts", [], boss).catch(() => [])).length, 0, "the table itself is closed");
  await f.cmd("onboarding.complete", { confirmed: true, unit_id: d.id }, ids.owner); await f.cmd("staff.assign", { user_id: staff, role: "storekeeper" }, boss); const seen = await f.read("onboarding", {}, staff); assert.equal(seen.allowed, false); assert.equal(seen.accounts, undefined); await refused(f.cmd("bank.remove", { id: a }, staff), "42501");
  const list = (await f.read("dealers")).rows; assert.ok(list.find(x => x.unit_id === d.id).onboarded_at); assert.equal(list.find(x => x.unit_id === o.id).onboarded_at, null);
});

test("OU-B05 once bills are out the GSTIN stays; other details and banks can still change", async () => {
  await f.cmd("onboarding.business", business, boss); await f.cmd("bank.save", bank, boss); await f.cmd("onboarding.complete", { confirmed: true }, boss);
  await f.seed("insert into trade_docs(company_id,unit_id,doc_type,doc_no,site_id,status,doc_date,created_by,posted_at) select company_id,unit_id,'invoice','NTI-1',id,'posted',current_date,$2,now() from trade_sites where unit_id=$1 limit 1", [d.id, boss]);
  await refused(f.cmd("onboarding.business", { ...business, gst_registered: false, pan: "AABCS1234K" }, boss), "23514", /cannot be replaced/); await f.cmd("onboarding.business", { ...business, city: "Ajmer" }, boss); assert.equal((await state()).business.city, "Ajmer"); assert.equal(await onboarded(), true);
});
