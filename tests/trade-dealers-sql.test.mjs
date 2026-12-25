import assert from "node:assert/strict";
import test from "node:test";
import { createTradeFixture, GSTIN_RJ, ids } from "../scripts/lib/trade-fixture.mjs";

// Dealers: each one is a complete, closed inventory system. Omalco adds, closes and deletes them; their own people log in.
let f, s, p;
test.before(async () => { f = await createTradeFixture(); });
test.after(async () => { await f?.close(); });
test.beforeEach(async () => { await f.start(); s = await f.setup(); p = f.people; });
test.afterEach(async () => { await f.rollback(); });
const n = Number;
const refused = (promise, code, text) => assert.rejects(promise, e => { assert.equal(e.code, code, e.message); if (text) assert.match(e.message, text); return true; });
/** A second dealer with its own administrator, storekeeper, product, customer and stock. */
async function second() {
  const d = await f.cmd("dealer.create", { name: "Sharma Aluminium", code: "SA", phone: "9810000077", address: "Shop 4, Test Road, Jaipur", state_code: "08", site_name: "Main store" }), dealer = d.dealer_id, boss = await f.person("sharma", "dealer_admin", dealer), clerk = await f.person("clerk", "dealer_staff", dealer), at = { unit: d.id, dealer, boss, clerk }; await f.onboard(d.id, { gstin: GSTIN_RJ, name: "Sharma Aluminium" }, boss);
  at.site = (await f.read("context", {}, boss)).sites[0].id; at.product = (await f.cmd("product.save", { profile_id: ids.profile2, hsn_code: "7604", gst_percent: 18, standard_lengths_mm: [5000] }, boss)).id; at.vendor = (await f.cmd("vendor.save", { name: "Jaipur Metals" }, boss)).id; at.customer = (await f.cmd("customer.save", { name: "Pink City Windows", phone: "9810000055", state_code: "08" }, boss)).id;
  await f.cmd("staff.assign", { user_id: clerk, role: "warehouse_manager" }, boss); await f.cmd("price.save", { label: "Track", product_id: at.product, basis: "kg", rate: 310 }, boss);
  return at;
}
async function stock(d, qty = 10) {
  const r = await f.cmd("receipt.create", { site_id: d.site, source_kind: "purchase", vendor_id: d.vendor, invoice_ref: `J-${f.nextId().slice(-5)}`, lines: [{ product_id: d.product, length_mm: 5000, qty }] }, d.clerk), line = (await f.read("doc.get", { id: r.id }, d.clerk)).lines[0].id;
  await f.cmd("receipt.verify", { id: r.id, line_id: line, length_mm: 5000, bundles: [{ qty, kg: qty * 4.75 }] }, d.clerk); return { id: r.id, lot: (await f.cmd("receipt.submit", { id: r.id, sop: await f.sop("material_receiving") }, d.clerk)).lots[0].id };
}

test("OU-D01 adding a dealer opens a complete system: site, procedures, alerts, Omalco as supplier, its own numbers", async () => {
  const d = await second(), c = await f.read("context", {}, d.boss);
  assert.deepEqual([c.unit.name, c.unit.entity_relation, c.super, c.hq, c.dealer_login, c.caps[0]], ["Sharma Aluminium", "separate_entity", true, false, true, "*"]); assert.equal(c.entity.state_code, "08"); assert.equal(Object.keys(c.sops).length, 26); assert.equal(c.units.length, 1, "a dealer never learns the names of the others");
  assert.deepEqual((await f.read("vendors", {}, d.boss)).rows.map(x => x.name).sort(), ["Jaipur Metals", "Omalco Extrusion"]); assert.ok(c.unit.settings.omalco_customer_id, "Omalco's own customer record is linked");
  const r = await stock(d); assert.match((await f.read("doc.get", { id: r.id }, d.boss)).doc_no, /^SA-GRN-\d{4}-000001$/); assert.deepEqual(await f.integrity(d.unit), []);
  await refused(f.cmd("dealer.create", { name: "Sharma Aluminium", code: "SB" }), "23505"); await refused(f.cmd("dealer.create", { name: "Another", code: "SA" }), "23505"); await refused(f.cmd("dealer.create", { name: "Another", code: "A1" }), "22023");
  await refused(f.cmd("dealer.create", { name: "Mine", code: "MM" }, d.boss), "42501"); await refused(f.cmd("dealer.create", { name: "Mine", code: "MM" }, p.stock), "42501"); await refused(f.read("dealers", {}, d.boss), "42501");
});
test("OU-D02 no dealer can see or touch another dealer's data, or Omalco's own customers and suppliers", async () => {
  const d = await second(), [lot] = (await f.receive(s)).lots, mine = await stock(d), sale = await f.sell(s, { unit_id: s.unit, customer_id: s.customer, lines: [{ product_id: s.track, length_mm: 5000, qty: 2, uom: "piece" }], payments: [{ mode: "cash", amount: 3363 }] });
  for (const who of [d.boss, d.clerk]) {
    await refused(f.read("stock", { unit_id: s.unit }, who), "42501", /another dealer/); await refused(f.read("doc.get", { id: sale.id }, who), "42501"); await refused(f.read("lot.get", { id: lot.id }, who), "42501");
    await refused(f.cmd("lot.move", { unit_id: s.unit, lot_id: lot.id, location: "RECEIVING" }, who), "42501"); await refused(f.cmd("lot.hold", { lot_id: lot.id, reason: "Not my bundle" }, who), "42501");
    const seen = JSON.stringify([await f.read("customers", { all: true, size: 100 }, who).catch(() => []), await f.read("vendors", {}, who), await f.read("stock", { group: "lot", size: 100 }, who), await f.read("docs", { doc_type: "receipt" }, who)]); assert.doesNotMatch(seen, /Raman|Noida|Shree|Om Udyog/); assert.equal((await f.read("scan", { code: lot.lot_code }, who)).kind, null);
  }
  const omalco = (await f.all("select customer_name from customers where company_id=$1", [ids.company])).map(x => x.customer_name); assert.ok(!omalco.includes("Pink City Windows") && !omalco.includes("Raman Fabricators"), "a dealer's customers do not enter Omalco's customer list");
  const names = JSON.stringify((await f.read("customers", { all: true, size: 100 }, d.boss)).rows); for (const x of omalco) if (x !== "Sharma Aluminium") assert.ok(!names.includes(x), `${x} is Omalco's customer`);
  await refused(f.cmd("sale.preview", { site_id: d.site, customer_id: s.customer, lines: [{ product_id: d.product, length_mm: 5000, qty: 2, uom: "piece" }] }, d.boss), "42501"); await refused(f.cmd("sale.preview", { site_id: d.site, lines: [{ product_id: s.track, length_mm: 5000, qty: 2, uom: "piece" }] }, d.boss), "42501"); await refused(f.cmd("sale.preview", { site_id: s.ou, lines: [] }, d.boss), "42501");
  await refused(f.cmd("receipt.create", { site_id: d.site, source_kind: "purchase", vendor_id: s.vendor, invoice_ref: "X1", lines: [{ product_id: d.product, length_mm: 5000, qty: 1 }] }, d.boss), "22023"); await refused(f.cmd("payment.receive", { site_id: d.site, invoice_id: sale.id, mode: "cash", amount: 1 }, d.boss), "42501");
  // The other way round: Om Udyog's own people reach nothing of Sharma's, and the ledger of each is complete by itself.
  await refused(f.read("doc.get", { id: mine.id }, p.stock), "42501"); await refused(f.read("stock", { unit_id: d.unit }, p.stock), "42501"); assert.deepEqual(await f.integrity(s.unit), []); assert.deepEqual(await f.integrity(d.unit), []);
});
test("OU-D03 what stays with Omalco: messages to its number, internal procedures, job numbers, its free stock, its books", async () => {
  const d = await second(); await f.seed("insert into whatsapp_inbound_messages(company_id,provider_message_id,from_phone,body,message_kind,received_at) values($1,'m-1','919810000001','Need OM-2045 for Omalco','text',now())", [ids.company]);
  assert.deepEqual((await f.read("whatsapp.inbox", {}, d.boss)).rows, []); assert.equal((await f.read("whatsapp.inbox", { unit_id: s.unit }, ids.owner)).rows.length, 1); assert.deepEqual(await f.read("procedures", {}, d.boss), []);
  const people = (await f.read("staff", {}, d.boss)).people.map(x => x.name).sort(); assert.deepEqual(people, ["Trade clerk", "Trade sharma"], "only the dealer's own people can be given a role"); await refused(f.cmd("staff.assign", { user_id: p.outsider, role: "auditor" }, d.boss), "42501"); assert.deepEqual((await f.read("staff", {}, d.boss)).branches, []);
  await refused(f.cmd("settings.save", { settings: { omalco_customer_id: null } }, d.boss), "42501"); await refused(f.cmd("unit.update", { entity_relation: "same_entity" }, d.boss), "42501"); await refused(f.read("omalco.customers", {}, d.boss), "42501"); await refused(f.read("omalco.requests", {}, d.boss), "42501");
  assert.equal((await f.read("dashboard", { kind: "executive" }, d.boss)).omalco, null); const log = await f.read("activity", { size: 100 }, d.boss); assert.ok(log.total > 0); assert.doesNotMatch(JSON.stringify(log.rows), new RegExp(s.unit), "the audit trail is the dealer's own");
  const req = await f.cmd("replenish.create", { site_id: d.site, reason: "Season stock", lines: [{ product_id: d.product, length_mm: 5000, qty: 20 }] }, d.boss); await refused(f.read("replenish.sources", { id: req.id }, d.boss), "42501"); await f.cmd("approval.decide", { unit_id: d.unit, id: req.approval_id, approve: true });
  const factory = await f.person("factory", "inventory_manager"); const list = (await f.read("omalco.requests", {}, factory)).rows; assert.deepEqual([list.length, list[0].dealer], [1, "Sharma Aluminium"]); assert.equal((await f.read("doc.get", { id: req.id }, factory)).id, req.id); await refused(f.read("stock", { unit_id: d.unit }, factory), "42501");
});
test("OU-D04 with several dealers the owner chooses one; a record opens its own dealer; labels name theirs", async () => {
  const d = await second(), mine = await stock(d), all = await f.read("context"); assert.equal(all.unit, null); assert.deepEqual(all.units.map(u => u.name), ["Om Udyog", "Sharma Aluminium"]);
  await assert.rejects(f.read("stock"), e => e.hint === "dealer"); assert.equal((await f.read("context", { unit_id: d.unit })).unit.name, "Sharma Aluminium"); const doc = await f.read("doc.get", { id: mine.id, unit_id: s.unit }); assert.equal(doc.unit.id, d.unit); assert.equal((await f.read("lot.get", { id: mine.lot, unit_id: s.unit })).unit_id, d.unit);
  const token = (await f.one("select token from trade_qr_tokens where ref_id=$1", [mine.lot])).token, scan = await f.read("scan", { unit_id: s.unit, code: token }); assert.deepEqual([scan.kind, scan.unit_id], ["other", d.unit]); assert.equal((await f.read("scan", { code: token }, p.stock)).kind, null, "staff of one dealer are not told about another");
  const board = (await f.read("dealers")).rows; assert.equal(board.find(x => x.unit_id === d.unit).bundles, 1); assert.equal(board.find(x => x.unit_id === s.unit).status, "open");
});
test("OU-D05 closing a dealer stops its logins and all work but keeps every record; reopening brings it back", async () => {
  const d = await second(), r = await stock(d); await assert.rejects(f.cmd("dealer.close", { unit_id: d.unit, reason: "Agreement ended" }), e => e.hint === "stock"); await refused(f.cmd("dealer.close", { unit_id: d.unit, reason: "Agreement ended", confirm_stock: true }, d.boss), "42501");
  await f.cmd("dealer.close", { unit_id: d.unit, reason: "Agreement ended", confirm_stock: true });
  await refused(f.read("stock", {}, d.boss), "42501"); await refused(f.read("stock", {}, d.clerk), "42501"); assert.equal(n((await f.one("select count(*) n from app_users where dealer_id=$1 and is_active", [d.dealer])).n), 0); await refused(f.cmd("lot.hold", { unit_id: d.unit, lot_id: r.lot, reason: "Closed dealer" }), "23514", /closed/);
  assert.equal((await f.read("doc.get", { id: r.id })).status, "posted", "the owner can still read the records"); assert.equal((await f.read("context")).unit.name, "Om Udyog", "one open dealer is left, so nothing has to be chosen"); await f.db.exec("select private.trade_sweep()");
  await f.cmd("dealer.reopen", { unit_id: d.unit }); assert.equal((await f.read("stock", {}, d.clerk)).total, 1); assert.deepEqual(await f.integrity(d.unit), []);
});
test("OU-D06 an unused dealer is deleted without a trace in the lists; a used one cannot be", async () => {
  const d = await f.cmd("dealer.create", { name: "Typing Mistake", code: "TM", site_name: "Main store" }), left = async () => n((await f.one("select (select count(*) from dealers where dealer_name='Typing Mistake')+(select count(*) from trade_units where code='TM')+(select count(*) from trade_sites where unit_id=$1)+(select count(*) from trade_staff where unit_id=$1)+(select count(*) from branches where branch_name like 'Typing%') n", [d.id])).n);
  assert.ok(await left() >= 4); await refused(f.cmd("dealer.delete", { unit_id: d.id, confirm_name: "Wrong" }), "22023"); await refused(f.cmd("dealer.delete", { unit_id: d.id, confirm_name: "Typing Mistake" }, p.stock), "42501"); assert.equal((await f.read("dealers", { id: d.id })).rows[0].used, null);
  await f.cmd("dealer.delete", { unit_id: d.id, confirm_name: "typing mistake" }); assert.equal(await left(), 0); assert.equal(n((await f.one("select count(*) n from audit_logs where action='trade_dealer.deleted'")).n), 1); await f.cmd("dealer.create", { name: "Typing Mistake", code: "TM" });
  await f.receive(s); await assert.rejects(f.cmd("dealer.delete", { unit_id: s.unit, confirm_name: "Om Udyog" }), e => e.hint === "used" && /Close it instead/.test(e.message)); const x = await f.cmd("dealer.create", { name: "Has Login", code: "HL" }); await f.person("haslogin", "dealer_admin", x.dealer_id); await assert.rejects(f.cmd("dealer.delete", { unit_id: x.id, confirm_name: "Has Login" }), /logins/);
});
test("OU-D07 an existing dealer record gets its system without a duplicate, and a dealer's administrator makes only staff logins of the own dealer", async () => {
  const old = f.nextId(); await f.seed("insert into dealers(id,company_id,dealer_name,dealer_code,is_active) values($1,$2,'Old Dealer','OLD-1',true)", [old, ids.company]); assert.equal((await f.read("dealers")).rows.find(x => x.dealer_id === old).status, "no_system");
  const u = await f.cmd("dealer.create", { dealer_id: old, code: "OLD" }); assert.equal(u.dealer_id, old); await refused(f.cmd("dealer.create", { dealer_id: old, code: "OLX" }), "23505"); assert.equal(n((await f.one("select count(*) n from dealers where dealer_name='Old Dealer'")).n), 1);
  const d = await second(), login = (who, more = {}) => f.asUser("select public.trade_staff_login($1::jsonb) r", [JSON.stringify({ full_name: "New Clerk", username: "new.clerk", email: "new.clerk@staff.invalid", token_hash: "b".repeat(64), dealer_id: s.unit, role_id: ids.owner, ...more })], who);
  await refused(login(d.clerk), "42501"); await refused(login(p.stock), "42501"); const made = (await login(d.boss))[0].r.id, inv = await f.one("select i.dealer_id, r.role_key from invitations i join roles r on r.id=i.role_id where i.id=$1", [made]); assert.deepEqual(inv, { dealer_id: d.dealer, role_key: "dealer_staff" }, "role and dealer come from the administrator, not from the request"); await refused(login(d.boss), "23505");
});
test("OU-D08 alerts and the customer record: they reach the dealer's own people, and an edit changes every field", async () => {
  const d = await second(), [r] = [await stock(d)]; await f.cmd("lot.damage", { lot_id: r.lot, qty: 1, reason: "Bent in the rack", sop: await f.sop("damaged_stock") }, d.clerk);
  const told = await f.all("select distinct u.dealer_id from notifications n join app_users u on u.id=n.recipient_user_id where n.entity_reference like 'trade:%' and n.title like '%damaged%'"); assert.deepEqual(told, [{ dealer_id: d.dealer }]);
  await f.cmd("customer.save", { id: d.customer, name: "Pink City Windows", phone: "9810000066", city: "Jaipur", state_code: "08" }, d.boss); const k = (await f.read("customers", { all: true }, d.boss)).rows[0]; assert.deepEqual([k.phone, k.city], ["9810000066", "Jaipur"]); await refused(f.cmd("customer.save", { id: s.customer, name: "Taken over" }, d.boss), "42501");
});
test("OU-D09 even a direct write by the table owner cannot join two dealers", async () => {
  const d = await second(), r = await stock(d);
  for (const [sql, params] of [["update trade_products set preferred_vendor_id=$1 where id=$2", [s.vendor, d.product]], ["insert into trade_customer_terms(company_id,unit_id,customer_id,updated_by) values($1,$2,$3,$4)", [ids.company, d.unit, s.customer, ids.owner]], ["insert into trade_staff(company_id,unit_id,user_id,site_id,role,assigned_by) values($1,$2,$3,$4,'auditor',$5)", [ids.company, d.unit, d.clerk, s.ou, ids.owner]]]) await f.all("savepoint x").then(() => assert.rejects(f.db.query(sql, params), e => e.code === "23503")).finally(() => f.db.exec("rollback to savepoint x"));
  assert.ok(r.lot);
});
test("OU-D10 a dealer login reading the shared tables directly finds no other dealer: branches, people, audit rows, dealer records", async () => {
  const d = await second(); await stock(d); await f.receive(s); const direct = async (sql, who) => f.asUser(sql, [], who);
  assert.deepEqual((await direct("select branch_name from branches", d.boss)).map(x => x.branch_name), ["Sharma Aluminium · Main store"]); assert.ok((await direct("select branch_name from branches", ids.owner)).length > 3, "Omalco still sees every branch");
  assert.deepEqual((await direct("select dealer_name from dealers", d.boss)).map(x => x.dealer_name), ["Sharma Aluminium"]); assert.ok((await direct("select dealer_id from app_users", d.boss)).every(x => x.dealer_id === d.dealer)); assert.equal((await direct("select 1 from customers", d.boss)).length, 0);
  assert.doesNotMatch(JSON.stringify(await direct("select new_value, previous_value from audit_logs_enterprise", d.boss)), new RegExp(`${s.unit}|Raman|Om Udyog`));
});

test("OU-D11 every table and view a dealer login can read directly is either shared or dealer-scoped", async () => {
  const company = (await f.one("select company_id c from trade_units limit 1")).c, open = [], boss = await f.person("reader", "dealer_admin", s.dealer);
  const shared = /^(aluminium_profiles|company_settings|feature_flags|roles|role_navigation|system_components|factory_calendar_(exceptions|settings)|pcda_master_(alloys|compliance_types|defect_types|die_types|document_types|finish_types|machine_types|packing_modes|production_stages|profile_categories|qty_methods|quality_parameters|surface_treatments|tempers|uoms))$/;
  const policies = await f.all("select tablename t, permissive p, qual q from pg_policies where schemaname='public' and cmd in ('SELECT','ALL') and qual is not null and roles && array['authenticated','public']::name[]");
  const tables = await f.all("select c.relname t from pg_class c where c.relnamespace='public'::regnamespace and c.relkind='r' and has_any_column_privilege('authenticated',c.oid,'select') and exists(select 1 from pg_attribute a where a.attrelid=c.oid and a.attname='company_id' and not a.attisdropped) and not exists(select 1 from pg_attribute a where a.attrelid=c.oid and a.attname='dealer_id' and not a.attisdropped) and c.relname <> 'portal_users'");
  for (const { t } of tables) {
    const mine = policies.filter(x => x.t === t), yes = mine.filter(x => x.p === "PERMISSIVE").map(x => `(${x.q})`); if (!yes.length) continue;
    const rule = [`(${yes.join(" or ")})`, ...mine.filter(x => x.p !== "PERMISSIVE").map(x => `(${x.q})`)].join(" and ");
    const [row] = await f.asUser(`select (${rule}) ok from (select (jsonb_populate_record(null::public."${t}", jsonb_build_object('company_id','${company}'))).*) as "${t}"`, [], boss);
    if (row.ok && !shared.test(t)) open.push(t);
  }
  assert.deepEqual(open.sort(), []);
});
