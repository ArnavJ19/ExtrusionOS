import assert from "node:assert/strict";
import test from "node:test";
import { createTradeFixture, GSTIN_RJ, ids } from "../scripts/lib/trade-fixture.mjs";

// Omalco's Dispatch and the dealers: who sees which dispatch, one supply route, the alert when the vehicle leaves, and what a dealer's count does.
let f, s, p, d;
test.before(async () => { f = await createTradeFixture(); });
test.after(async () => { await f?.close(); });
test.beforeEach(async () => { await f.start(); s = await f.setup({ relation: "separate_entity" }); p = f.people; p.boss = await f.person("boss", "dealer_admin", s.dealer); d = await second(); });
test.afterEach(async () => { await f.rollback(); });
const n = Number;
const refused = (promise, code, text) => assert.rejects(promise, e => { assert.equal(e.code, code, e.message); if (text) assert.match(e.message, text); return true; });
const info = async (order, who = ids.owner) => (await f.asUser("select public.dealer_supply_info($1) r", [order], who))[0].r;
const supply = async (command, payload, who = ids.owner) => { const r = (await f.asUser("select public.dealer_supply_command($1,$2) r", [command, JSON.stringify(payload)], who))[0].r; await f.settle(); return r; };
const status = async id => (await f.one("select delivery_status s from dispatches where id=$1", [id])).s;
const inbox = async (type, who) => f.all("select * from notifications where notification_type=$1 and ($2::uuid is null or recipient_user_id=$2) order by created_at", [type, who ?? null]);

async function second() {
  const x = await f.cmd("dealer.create", { name: "Sharma Aluminium", code: "SA", phone: "9810000077", address: "Shop 4, Test Road, Jaipur", state_code: "08", site_name: "Main store" });
  const boss = await f.person("sharma", "dealer_admin", x.dealer_id); await f.onboard(x.id, { gstin: GSTIN_RJ, name: "Sharma Aluminium" }, boss); const site = (await f.read("context", {}, boss)).sites[0].id;
  const product = (await f.cmd("product.save", { profile_id: ids.profile2, hsn_code: "7604", gst_percent: 18, finish: "Mill", standard_lengths_mm: [5000] }, boss)).id;
  return { unit: x.id, dealer: x.dealer_id, boss, site, product };
}
const finished = (...a) => f.finished(...a), pack = (...a) => f.pack(...a), move = (...a) => f.move(...a);
/** An approved request of a dealer. */
async function requested(who, site, product, qty) {
  const r = await f.cmd("replenish.create", { site_id: site, reason: "Counter stock is low", lines: [{ product_id: product, length_mm: 5000, qty }] }, who);
  await f.cmd("approval.decide", { unit_id: site === s.ou ? s.unit : d.unit, id: r.approval_id, approve: true });
  return { id: r.id, line: (await f.read("doc.get", { id: r.id })).lines[0].id };
}
/** Om Udyog asks for `bundles` finished bundles and Omalco sends them. */
async function sent(bundles = 2, tag = "A") {
  const batches = []; for (let i = 0; i < bundles; i++) batches.push(await finished(`OM-${tag}${i + 1}`));
  const r = await requested(p.boss, s.ou, s.track, bundles * 20), o = await f.cmd("replenish.supply", { id: r.id, batch_ids: batches, lines: [{ line_id: r.line, rate: 240 }] });
  const dispatch = await pack(o.order_id); await move(dispatch, "dispatched");
  return { request: r, order: o.order_id, dispatch, batches };
}
/** Counts a dispatch at the store. `count(line, i)` gives what was found. */
async function receive(dispatch, count = l => ({ bundles: [{ qty: n(l.data.expected.qty), kg: n(l.data.expected.kg) }] }), who = p.supervisor, approver = p.stock) {
  const r = await f.cmd("receipt.create", { site_id: s.ou, source_kind: "omalco_dispatch", source_id: dispatch }, who), lines = (await f.read("doc.get", { id: r.id }, who)).lines;
  for (const [i, l] of lines.entries()) await f.cmd("receipt.verify", { id: r.id, line_id: l.id, length_mm: 5000, ...count(l, i) }, who);
  // As in a real commit, the checks held back to the end of the transaction run while the dealer is still the person signed in.
  const done = (await f.asUser("select public.trade_command('receipt.submit',$1) r", [JSON.stringify({ id: r.id, sop: await f.sop("material_receiving"), request_id: f.nextId() })], who))[0].r; await f.asUser("set constraints all immediate", [], who); await f.settle();
  if (done.approval_id) { assert.equal(await status(dispatch), "dispatched", "nothing is delivered before the dealer approves its receipt"); await f.cmd("approval.decide", { id: done.approval_id, approve: true, note: "Checked", sop: await f.sop("goods_receipt_approval") }, approver); }
  return r.id;
}

test("OU-L01 each dealer sees its own dispatches only: not another dealer's, not an ordinary customer's, not by number, not from the tables", async () => {
  const a = await sent(1, "A"), batch = await finished("OM-S1");
  const rq = await requested(d.boss, d.site, d.product, 20), so = await f.cmd("replenish.supply", { id: rq.id, batch_ids: [batch], lines: [{ line_id: rq.line, rate: 250 }] }), b = await pack(so.order_id); await move(b, "dispatched");
  const other = f.nextId(); await f.seed("insert into orders(id,company_id,order_number,customer_id,order_date,priority,current_stage) values($1,$2,'SO-PLAIN',$3,current_date,'normal','dispatched')", [other, ids.company, ids.customer2]);
  const line = f.nextId(); await f.seed("insert into order_items(id,company_id,order_id,profile_id,item_description,quantity_pieces) values($1,$2,$3,$4,'Plain',10)", [line, ids.company, other, ids.profile2]);
  const plain = await f.dispatchLine({ order: other, line, kg: 57, daysAgo: 1 });
  const seen = async who => (await f.read("omalco.dispatches", { size: 100 }, who)).rows.map(x => x.id);
  assert.deepEqual(await seen(p.boss), [a.dispatch]); assert.deepEqual(await seen(d.boss), [b]); assert.deepEqual(await seen(p.keeper), [a.dispatch]);
  for (const [who, mine, others] of [[p.boss, a.dispatch, [b, plain, f.nextId()]], [d.boss, b, [a.dispatch, plain, f.nextId()]]]) {
    assert.equal((await f.read("omalco.dispatch", { id: mine }, who)).id, mine); const said = new Set();
    for (const id of others) { await assert.rejects(f.read("omalco.dispatch", { id }, who), e => { assert.equal(e.code, "42501"); said.add(e.message); return true; }); await refused(f.cmd("receipt.create", { site_id: who === p.boss ? s.ou : d.site, source_kind: "omalco_dispatch", source_id: id }, who), "42501"); }
    assert.equal(said.size, 1, "the answer does not tell whether the number exists");
    for (const t of ["dispatches", "packing_list_items", "dispatch_status_history", "dispatch_document_amendments", "credit_note_packing_lines"]) assert.equal((await f.asUser(`select id from ${t}`, [], who).catch(e => { assert.equal(e.code, "42501"); return []; })).length, 0, t);
    assert.deepEqual(await f.asUser("select * from public.dealer_order_dispatches($1)", [other], who), []);
    for (const [sql, args] of [["select public.dealer_supply_info($1)", [a.order]], ["select public.dealer_supply_command('destination',$1)", [JSON.stringify({ order_id: a.order, site_id: s.ou })]], ["select public.transition_dispatch_delivery_atomic($1,'delivered',null,null)", [mine]]]) await refused(f.asUser(sql, args, who), "42501");
  }
  await refused(f.read("omalco.dispatches", { unit_id: s.unit }, d.boss), "42501"); await refused(f.read("omalco.dispatch", { unit_id: s.unit, id: a.dispatch }, d.boss), "42501");
  assert.ok((await f.asUser("select id from dispatches", [], ids.owner)).length >= 3, "Omalco still sees every dispatch");
  await f.db.exec("reset role; grant usage on schema storage to authenticated; grant select on storage.objects to authenticated");   // as on the hosted project; undone with the test
  await f.seed("insert into storage.objects(bucket_id,name) values('dispatch-documents',$1)", [`${ids.company}/dispatches/${a.dispatch}/lr.pdf`]);
  for (const [who, count] of [[ids.owner, 1], [p.boss, 0], [d.boss, 0]]) assert.equal((await f.asUser("select name from storage.objects where bucket_id='dispatch-documents'", [], who)).length, count);
  // Every function that takes a dispatch refuses a dealer login, or answers with nothing.
  const fns = await f.all("select p.proname, p.proretset from pg_proc p where p.pronamespace='public'::regnamespace and p.prokind='f' and p.pronargs - p.pronargdefaults <= 1 and p.pronargs >= 1 and p.proargtypes[0]='uuid'::regtype and p.proargnames[1] ~ 'dispatch' and has_function_privilege('authenticated',p.oid,'execute')"); assert.ok(fns.length > 2);
  for (const x of fns) { const out = await f.asUser(`select to_jsonb(q) r from public.${x.proname}($1) q`, [plain], p.boss).catch(() => []); assert.ok(out.every(r => r.r === null || (Array.isArray(r.r) && !r.r.length) || Object.values(r.r).every(v => v === null)), `${x.proname} answers a dealer: ${JSON.stringify(out).slice(0, 200)}`); }
});

test("OU-L02 two dealers can never stand behind the same Omalco customer", async () => {
  const mine = (await f.read("context", {}, p.boss)).unit.settings.omalco_customer_id; assert.ok(mine);
  await refused(f.cmd("settings.save", { unit_id: d.unit, settings: { omalco_customer_id: mine } }), "23505", /Another dealer/);
  await refused(f.cmd("settings.save", { settings: { omalco_customer_id: mine } }, d.boss), "42501");
  await assert.rejects(f.seed("update trade_units set settings=settings||jsonb_build_object('omalco_customer_id',$2::text) where id=$1", [d.unit, mine]), { code: "23505" });
});

test("OU-L03 the order carries the dealer and the store; it can change until material leaves", async () => {
  const batch = await finished("OM-D1"), r = await requested(p.boss, s.ou, s.track, 20), o = await f.cmd("replenish.supply", { id: r.id, batch_ids: [batch], lines: [{ line_id: r.line, rate: 240 }] });
  let x = await info(o.order_id); assert.deepEqual([x.dealer.name, x.site.name, x.left, x.can_set, x.sites.length], ["Om Udyog", "Om Udyog counter", false, true, x.sites.length]); assert.ok(x.sites.some(y => y.id === s.mnd)); assert.match(x.request, /^OU-/);
  await refused(supply("destination", { order_id: o.order_id, site_id: d.site }), "42501", /store of this dealer/); await refused(supply("destination", { order_id: o.order_id, site_id: s.mnd }, ids.accounts), "42501");
  await supply("destination", { order_id: o.order_id, site_id: s.mnd }); assert.equal((await info(o.order_id)).site.id, s.mnd);
  const dispatch = await pack(o.order_id); assert.equal((await f.read("omalco.dispatch", { id: dispatch }, p.boss)).site, "Mundka warehouse");
  await refused(f.read("omalco.dispatch", { id: dispatch }, p.keeper), "42501"); assert.equal((await f.read("omalco.dispatches", {}, p.mundka)).total, 1, "a store's own staff see what is coming to that store");
  await move(dispatch, "dispatched"); await refused(supply("destination", { order_id: o.order_id, site_id: s.ou }), "23514", /already left/);
  const plain = f.nextId(); await f.seed("insert into orders(id,company_id,order_number,customer_id,order_date,priority,current_stage) values($1,$2,'SO-P2',$3,current_date,'normal','order_confirmed')", [plain, ids.company, ids.customer2]).catch(async () => f.raw("insert into orders(id,company_id,order_number,customer_id,order_date,priority,current_stage) values($1,$2,'SO-P2',$3,current_date,'normal','confirmed')", [plain, ids.company, ids.customer2]));
  assert.equal(await info(plain), null, "an ordinary customer's order has no dealer panel"); await refused(supply("destination", { order_id: plain, site_id: s.ou }), "23514");
});

test("OU-L04 finished stock is reserved on an Omalco order and leaves through Dispatch, never by a side route", async () => {
  const a = await finished("OM-F1"), b = await finished("OM-F2"), r = await requested(p.boss, s.ou, s.track, 60);
  await refused(f.cmd("replenish.allocate", { id: r.id, batch_ids: [a] }), "22023"); await refused(f.cmd("replenish.supply", { id: r.id, batch_ids: [a], lines: [{ line_id: r.line, rate: 240 }] }, ids.inventory), "42501"); await refused(f.cmd("replenish.supply", { id: r.id, batch_ids: [a], lines: [{ line_id: r.line, rate: 240 }] }, p.boss), "42501");
  await refused(f.cmd("replenish.supply", { id: r.id, batch_ids: [a], lines: [{ line_id: r.line }] }), "22023"); await refused(f.cmd("replenish.supply", { id: r.id, batch_ids: [a, f.nextId()], lines: [{ line_id: r.line, rate: 240 }] }), "23514", /no longer free/);
  await refused(f.cmd("replenish.supply", { id: r.id, batch_ids: [a, b], lines: [{ line_id: r.line, rate: 240, qty: 21 }] }), "23514", /still to be supplied/);
  const o = await f.cmd("replenish.supply", { id: r.id, batch_ids: [a, b], lines: [{ line_id: r.line, rate: 240, qty: 20 }] }); assert.equal(o.reserved, 2);
  assert.equal((await f.one("select count(*) c from stock_transfers")).c.toString(), "0"); const item = await f.one("select * from order_items where order_id=$1", [o.order_id]); assert.equal(n(item.quantity_pieces), 60);
  const cover = (await f.one("select private.stock_line_quantities($1,$2) q", [ids.company, item.id])).q; assert.ok(Math.abs(n(cover.stock_covered_kg) - n(item.quantity_kg) * 2 / 3) < 0.01, "only the last 20 pieces are left to make");
  const src = await f.read("replenish.sources", { id: r.id }, ids.inventory); assert.equal(n(src[0].needed), 0); assert.deepEqual(src[0].bundles, [], "a reserved bundle is not offered again");
  const dispatch = await pack(o.order_id); await move(dispatch, "dispatched"); assert.equal((await f.one("select count(*) c from profile_stock_reservations where order_id=$1 and status='consumed'", [o.order_id])).c.toString(), "2");
  await receive(dispatch); assert.equal((await f.read("doc.get", { id: r.id }, p.boss)).status, "partly_received"); assert.equal(n((await f.read("doc.get", { id: r.id }, p.boss)).lines[0].qty_received), 40);
  const trace = (await f.read("lot.get", { id: (await f.one("select id from trade_lots where unit_id=$1 limit 1", [s.unit])).id }, ids.owner)).trace; assert.match(trace.omalco.bundle, /^OM-F/); assert.deepEqual(await f.integrity(s.unit), []);
});

test("OU-L05 the dealer sees a dispatch being prepared, is told once when it leaves, and never sees Omalco's own notes", async () => {
  const batch = await finished("OM-V1"), r = await requested(p.boss, s.ou, s.track, 20), o = await f.cmd("replenish.supply", { id: r.id, batch_ids: [batch], lines: [{ line_id: r.line, rate: 240 }] }), id = await pack(o.order_id);
  let x = await f.read("omalco.dispatch", { id }, p.boss); assert.deepEqual([x.stage, x.left_at, x.vehicle, x.lines.length], ["preparing", null, "DL01AB1234", 1]); assert.equal((await inbox("trade_omalco_dispatched")).length, 0); await refused(f.cmd("receipt.create", { site_id: s.ou, source_kind: "omalco_dispatch", source_id: id }, p.boss), "23514", /not left/);
  await move(id, "dispatched"); await move(id, "in_transit");
  const told = await inbox("trade_omalco_dispatched"), who = told.map(y => y.recipient_user_id); assert.ok(who.includes(p.boss), "the dealer's owner is told"); assert.ok(who.includes(p.keeper) && !who.includes(d.boss) && !who.includes(ids.owner)); assert.equal(new Set(who).size, who.length, "each person once");
  assert.equal(told[0].action_link, `/ims/incoming/${id}`); assert.match(told[0].title, /has left Omalco/); assert.match(told[0].body, /1 bundle, 96 kg.*DL01AB1234.*Mahesh/); assert.equal((await f.read("alerts", {}, p.boss)).rows.find(y => y.dispatch_id)?.dispatch_id, id);
  x = await f.read("omalco.dispatch", { id }, p.boss); assert.deepEqual([x.stage, x.driver, x.driver_phone, x.transporter, x.lr, x.site], ["on_the_way", "Mahesh", "9810000099", "Test Roadways", "LR-77", "Om Udyog counter"]); assert.ok(x.left_at && x.expected_at);
  assert.deepEqual([x.lines[0].bundle, n(x.lines[0].pieces), n(x.lines[0].length_mm), n(x.lines[0].kg)], ["OM-V1", 20, 5000, 96]); assert.doesNotMatch(JSON.stringify(x), /INTERNAL|margin|cost|remarks/i);
  await refused(f.read("omalco.dispatches", {}, p.seller), "42501"); assert.equal((await f.read("omalco.dispatches", { status: "preparing" }, p.boss)).total, 0); assert.equal((await f.read("omalco.dispatches", { status: "on_the_way" }, p.boss)).total, 1);
  await receive(id); assert.equal((await f.read("alerts", {}, p.boss)).rows.filter(y => y.dispatch_id).length, 0, "the alert closes itself"); assert.ok((await inbox("trade_omalco_dispatched")).every(y => y.resolved_at));
});

test("OU-L06 a full, undamaged count delivers Omalco's dispatch by itself, without a file and without a missing-proof reminder", async () => {
  const x = await sent(2, "M"), receipt = await receive(x.dispatch);
  const row = await f.one("select * from dispatches where id=$1", [x.dispatch]); assert.equal(row.delivery_status, "delivered", JSON.stringify((await info(x.order)).receipts[0].issues)); assert.ok(row.delivered_at);
  const rec = await f.one("select * from delivery_receipts where dispatch_id=$1", [x.dispatch]); assert.deepEqual([rec.receiving_company, rec.acknowledgement, rec.accepted_all, rec.received_bundles, n(rec.shortage_kg), n(rec.damaged_kg)], ["Om Udyog", "dealer_system", true, 2, 0, 0]); assert.match(rec.receiver_name, /supervisor/);
  assert.equal((await f.one("select count(*) c from delivery_dispositions where dispatch_id=$1 and disposition='accepted'", [x.dispatch])).c.toString(), "2"); assert.equal((await f.one("select current_stage c from orders where id=$1", [x.order])).c, "delivered");
  assert.equal((await f.one("select dealer_id d from orders where id=$1", [x.order])).d, null, "Omalco's order is not stamped with the dealer who counted");
  assert.equal((await f.one("select private.olo_shipment_state($1,$2) r", [ids.company, x.dispatch])).r.state, "pod_received"); assert.equal((await inbox("dealer_receipt_issue")).length, 0);
  const i = await info(x.order); assert.deepEqual([i.receipts[0].state, i.receipts[0].receipt_id, i.receipts[0].issues], ["matched", receipt, []]); assert.equal(n((await f.one("select sum(kg) kg from trade_lots where unit_id=$1", [s.unit])).kg), 192);
  assert.equal((await f.one("select count(*) c from olo_engine_errors")).c.toString(), "0"); assert.deepEqual(await f.integrity(s.unit), []);
});

for (const [name, count, what, short] of [
  ["a missing bundle", (l, i) => i ? { bundles: [] } : { bundles: [{ qty: 20, kg: 96 }] }, "missing", 96],
  ["a short bundle", (l, i) => ({ bundles: [i ? { qty: 18, kg: 86.4 } : { qty: 20, kg: 96 }] }), "short", 9.6],
  ["a damaged bundle", (l, i) => ({ bundles: [{ qty: 20, kg: 96 }], ...(i ? { condition: "bent", disposition: "quarantine", note: "Bent in transit" } : {}) }), "damaged", 0],
  ["a refused bundle", (l, i) => ({ bundles: [{ qty: 20, kg: 96 }], ...(i ? { disposition: "reject", note: "Wrong colour" } : {}) }), "refused", 0],
]) test(`OU-L07 ${name} keeps the dispatch open until Omalco has checked it`, async () => {
  const reviewer = what === "short" ? await f.person("gatehead", "dispatch_manager") : ids.owner, x = await sent(2, "P"), receipt = await receive(x.dispatch, count);
  assert.equal(await status(x.dispatch), "dispatched"); const t = (await info(x.order)).receipts[0]; assert.equal(t.state, "open"); assert.equal(t.issues.length, 1); assert.ok(t.issues[0].what.includes(what), JSON.stringify(t.issues)); assert.equal(n(t.shortage_kg), short);
  const told = await inbox("dealer_receipt_issue"); assert.ok(told.some(y => y.recipient_role === "dispatch_manager") && told.every(y => y.action_link === `/dispatches/${x.dispatch}`)); assert.equal((await f.read("omalco.dispatch", { id: x.dispatch }, p.boss)).review.state, "open");
  await refused(f.asUser("select public.transition_dispatch_delivery_atomic($1,'delivered',null,null)", [x.dispatch], ids.owner), "23514", /reported a problem/);
  await refused(supply("review", { receipt_id: receipt, note: "Looks fine to us" }, p.boss), "42501"); await refused(supply("review", { receipt_id: receipt, note: "Checked with driver" }, ids.accounts), "42501"); await refused(supply("review", { receipt_id: receipt, note: "ok" }), "22023");
  await supply("review", { receipt_id: receipt, note: "Checked with the driver; credit note agreed" }, reviewer);
  assert.equal(await status(x.dispatch), "delivered"); const rec = await f.one("select * from delivery_receipts where dispatch_id=$1", [x.dispatch]); assert.deepEqual([rec.accepted_all, n(rec.shortage_kg)], [false, short]); assert.match(rec.note, /credit note agreed/);
  assert.ok((await inbox("dealer_receipt_issue")).every(y => y.resolved_at)); await refused(supply("review", { receipt_id: receipt, note: "Checked once more" }), "23514", /already been checked/); assert.match((await f.read("omalco.dispatch", { id: x.dispatch }, p.boss)).review.note, /credit note agreed/); assert.deepEqual(await f.integrity(s.unit), []);
});

test("OU-L08 a normal customer's dispatch still needs its proof of delivery", async () => {
  const order = f.nextId(), line = f.nextId(); await f.seed("insert into orders(id,company_id,order_number,customer_id,order_date,priority,current_stage) values($1,$2,'SO-P3',$3,current_date,'normal','dispatched')", [order, ids.company, ids.customer2]); await f.seed("insert into order_items(id,company_id,order_id,profile_id,item_description,quantity_pieces) values($1,$2,$3,$4,'Plain',10)", [line, ids.company, order, ids.profile2]);
  const id = await f.dispatchLine({ order, line, kg: 57, daysAgo: 1 }); await refused(f.asUser("select public.transition_dispatch_delivery_atomic($1,'delivered',null,null)", [id], ids.owner), "23514", /Proof of delivery/); assert.equal((await inbox("trade_omalco_dispatched")).length, 0);
});

test("OU-L09 a fault in Omalco's own packing record never undoes the dealer's receipt: the stock is in, the dispatch stays open and Omalco is told", async () => {
  const x = await sent(1, "Z"); await f.seed("update packing_list_items set source_line_id=null where dispatch_id=$1", [x.dispatch]); const receipt = await receive(x.dispatch);
  assert.equal((await f.read("doc.get", { id: receipt }, p.boss)).status, "posted"); assert.equal(n((await f.one("select sum(kg) kg from trade_lots where unit_id=$1", [s.unit])).kg), 96); assert.equal(await status(x.dispatch), "dispatched");
  const t = (await info(x.order)).receipts[0]; assert.deepEqual([t.state, t.issues[0].what], ["open", ["not_closed"]]); assert.ok((await inbox("dealer_receipt_issue")).length > 0); assert.deepEqual(await f.integrity(s.unit), []);
});
