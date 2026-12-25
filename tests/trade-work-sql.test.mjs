import assert from "node:assert/strict"; import test from "node:test";
import { GSTIN_RJ, createTradeFixture, ids } from "../scripts/lib/trade-fixture.mjs";

// Receiving in one step, work given to a person, accessories from a list and the file list.
let f, s, p, boss;
test.before(async () => { f = await createTradeFixture(); }); test.after(async () => { await f?.close(); });
test.beforeEach(async () => { await f.start(); s = await f.setup({ relation: "separate_entity" }); p = f.people; boss = await f.person("dealerboss", "dealer_admin", s.dealer); }); test.afterEach(async () => { await f.rollback(); });
const no = async (work, pattern) => { await f.db.exec("savepoint t"); await assert.rejects(work, e => { assert.match(e.message, pattern); return true; }); await f.db.exec("rollback to savepoint t"); };
const n = Number, sop = () => f.sop("material_receiving");
const open = async (lines, more = {}) => (await f.cmd("receipt.create", { unit_id: s.unit, site_id: s.ou, source_kind: "purchase", vendor_id: s.vendor, invoice_ref: "INV-77", lines, ...more })).id;

test("OU-T01 a delivery that is right is received in one step, in the usual bundles, and posted by a person who may approve", async () => {
  const id = await open([{ product_id: s.track, length_mm: 5000, qty: 50 }, { product_id: s.lock, qty: 12 }]);
  await no(() => f.cmd("receipt.arrived", { id, sop: {} }, p.warehouse), /every bundle was counted/); await no(() => f.cmd("receipt.arrived", { id, counted: true, sop: {} }, p.warehouse), /confirm "/); await no(async () => f.cmd("receipt.arrived", { id, counted: true, sop: await sop() }, p.seller), /does not allow/);
  await f.cmd("receipt.arrived", { id, counted: true, sop: await sop() }, p.warehouse); const d = await f.read("doc.get", { id }); assert.equal(d.status, "posted"); assert.equal(d.data.one_step, 2);
  const lots = await f.all("select l.qty, l.weight_basis, q.sku from trade_lots l join trade_products q on q.id=l.product_id where l.site_id=$1 order by q.sku, l.qty desc", [s.ou]); assert.deepEqual(lots.map(x => n(x.qty)), [12, 20, 20, 10]); assert.ok(lots.slice(1).every(x => x.weight_basis === "theoretical"), "nobody claims a weighing");
  assert.deepEqual(await f.integrity(), []); await no(async () => f.cmd("receipt.arrived", { id, counted: true, sop: await sop() }, p.warehouse), /is posted/);
});

test("OU-T02 a line with a difference is entered first; the rest follows in one step and a second person decides", async () => {
  const id = await open([{ product_id: s.track, length_mm: 5000, qty: 20 }, { product_id: s.lock, qty: 12 }]), lines = (await f.read("doc.get", { id })).lines;
  await f.cmd("receipt.verify", { id, line_id: lines[0].id, length_mm: 5000, bundles: [{ qty: 18 }] }, p.warehouse); await f.cmd("receipt.arrived", { id, counted: true, sop: await sop() }, p.warehouse);
  const d = await f.read("doc.get", { id }); assert.equal(d.status, "approval"); assert.deepEqual(d.data.discrepancies, ["short"]); assert.equal(n(d.lines[0].qty), 18); assert.equal(n(d.lines[1].qty), 12);
  const other = await open([{ product_id: s.lock, qty: 5 }], { invoice_ref: "INV-78" }), l = (await f.read("doc.get", { id: other })).lines[0]; await f.cmd("receipt.verify", { id: other, line_id: l.id, bundles: [{ qty: 5 }] }, p.warehouse); await no(async () => f.cmd("receipt.arrived", { id: other, counted: true, sop: await sop() }, p.warehouse), /already verified/);
  const third = await open([{ product_id: s.lock, qty: 5 }], { invoice_ref: "INV-79" }); await f.seed("update trade_sop_rules set enforced=true where op_key='physical_verification'"); await no(async () => f.cmd("receipt.arrived", { id: third, counted: true, sop: await sop() }, p.warehouse), /one by one/);
});

test("OU-T03 an Omalco dispatch received in one step keeps its bundles and is delivered at Omalco by itself", async () => {
  const batch_ids = []; for (const x of ["OM-1", "OM-2"]) batch_ids.push(await f.finished(x));
  const ask = await f.cmd("replenish.create", { unit_id: s.unit, site_id: s.ou, reason: "Stock", lines: [{ product_id: s.track, length_mm: 5000, qty: 40 }] }, boss); await f.cmd("approval.decide", { unit_id: s.unit, id: ask.approval_id, approve: true });
  const line_id = (await f.read("doc.get", { id: ask.id })).lines[0].id, order = await f.cmd("replenish.supply", { id: ask.id, batch_ids, lines: [{ line_id, rate: 250 }] }), dispatch = await f.pack(order.order_id); await f.move(dispatch, "dispatched");
  const receipt = (await f.cmd("receipt.create", { site_id: s.ou, source_kind: "omalco_dispatch", source_id: dispatch }, p.warehouse)).id; await f.cmd("receipt.arrived", { id: receipt, counted: true, sop: await sop() }, p.warehouse);
  assert.equal((await f.one("select status from trade_docs where id=$1", [receipt])).status, "posted"); assert.equal((await f.all("select 1 from trade_lots where site_id=$1", [s.ou])).length, 2, "two bundles stay two"); assert.equal((await f.one("select delivery_status from dispatches where id=$1", [dispatch])).delivery_status, "delivered");
});

test("OU-T04 an alert is given to a named person of that site, who may then work on it whatever their role", async () => {
  await f.receive(s); const lot = await f.one("select id from trade_lots limit 1"); await f.cmd("lot.damage", { lot_id: lot.id, qty: 2, reason: "Bent at one end", sop: await f.sop("damaged_stock") }, p.warehouse);
  const seen = await f.read("alerts", {}, boss), a = seen.rows.find(x => x.event_key === "damaged_stock"); assert.equal(seen.can_give, true); assert.ok(seen.people.some(x => x.id === p.keeper && x.sites.length === 1) && seen.people.some(x => x.id === boss && x.sites === null)); assert.ok(!seen.people.some(x => [p.outsider, ids.owner].includes(x.id)));
  const plain = await f.read("alerts", {}, p.keeper); assert.equal(plain.can_give, false); assert.deepEqual(plain.people, []);
  await no(() => f.cmd("alert.resolve", { id: a.id, resolution: "Straightened the pieces" }, p.keeper), /another role/); await no(() => f.cmd("alert.assign", { id: a.id, user_id: p.supervisor }, p.keeper), /Only a manager/); await no(() => f.cmd("alert.assign", { id: a.id, user_id: p.mundka }, boss), /works at this site/); await no(() => f.cmd("alert.assign", { id: a.id, user_id: p.outsider }, boss), /works at this site/); await no(() => f.cmd("alert.assign", { id: a.id, user_id: p.keeper, due_on: "2020-01-01" }, boss), /in the past/);
  assert.match((await f.cmd("alert.assign", { id: a.id, user_id: p.keeper, note: "Mark them red", due_on: "2099-01-31" }, boss)).message, /^Given to Trade keeper/);
  const told = await f.one("select * from notifications where recipient_user_id=$1 and notification_type='trade_task'", [p.keeper]); assert.match(told.title, /^For you: /); assert.equal(told.body, "Mark them red");
  const mine = await f.read("alerts", { status: "mine" }, p.keeper); assert.equal(mine.total, 1); assert.deepEqual([mine.rows[0].assigned_name, mine.rows[0].assigned_by, mine.rows[0].mine, mine.rows[0].assign_note], ["Trade keeper", "Trade dealerboss", true, "Mark them red"]); assert.equal(new Date(mine.rows[0].due_at).toISOString(), "2099-01-31T18:29:00.000Z");
  await f.cmd("alert.acknowledge", { id: a.id }, p.keeper); await f.cmd("alert.assign", { id: a.id, user_id: p.supervisor }, p.stock); assert.deepEqual(await f.one("select status, acknowledged_by from trade_alerts where id=$1", [a.id]), { status: "open", acknowledged_by: null }, "the new person has not started"); await no(() => f.cmd("alert.resolve", { id: a.id, resolution: "Straightened the pieces" }, p.keeper), /another role/); await f.cmd("alert.resolve", { id: a.id, resolution: "Straightened the pieces" }, p.supervisor); await no(() => f.cmd("alert.assign", { id: a.id, user_id: p.keeper }, boss), /already closed/);
});

test("OU-T05 a task is written for a person; it is overdue like an alert, and another dealer's people are never offered", async () => {
  const o = await f.cmd("dealer.create", { name: "Sharma Aluminium", code: "SA", site_name: "Main store" }); await f.onboard(o.id, { gstin: GSTIN_RJ, name: "Sharma Aluminium" }); const stranger = await f.person("sharma", "dealer_admin", o.dealer_id);
  await no(() => f.cmd("task.create", { title: "Count the hooks", user_id: p.keeper }, p.keeper), /Only a manager/); await no(() => f.cmd("task.create", { title: "Count the hooks", user_id: stranger }, boss), /works at this site/); await no(() => f.cmd("task.create", { title: "Count the hooks", user_id: p.keeper, site_id: s.mnd }, boss), /works at this site/); await no(() => f.cmd("task.create", { title: "x", user_id: p.keeper }, boss), /What to do/);
  const { id } = await f.cmd("task.create", { title: "Clean rack R01", note: "Before the count", user_id: p.keeper, site_id: s.ou, priority: "high", due_on: "2099-02-01" }, boss); const [row] = (await f.read("alerts", { status: "mine" }, p.keeper)).rows; assert.deepEqual([row.title, row.event, row.priority], ["Clean rack R01", "Task for a person", "high"]); assert.ok(!(await f.read("alerts", {}, stranger)).rows.some(x => x.id === id));
  await f.seed("update trade_alerts set due_at=now()-interval '1 hour' where id=$1", [id]); await f.db.query("select private.trade_sweep()").catch(async () => f.db.query("select public.trade_sweep()")); assert.ok((await f.one("select escalated_at from trade_alerts where id=$1", [id])).escalated_at); assert.ok(await f.one("select 1 from notifications where recipient_user_id=$1 and title like 'Overdue: Clean rack%'", [boss]), "the owner hears of it");
  await f.cmd("alert.resolve", { id, resolution: "Cleaned and labelled" }, p.keeper); assert.equal((await f.read("alerts", { status: "mine" }, p.keeper)).total, 0);
});

test("OU-T06 accessories come in from a list: checked first, all or nothing, and an existing one changes only when asked", async () => {
  const row = (sku, more = {}) => ({ sku, name: `Item ${sku}`, uom: "piece", hsn_code: "8302", gst_percent: "18", ...more }), bring = (rows, more = {}, who = p.stock) => f.cmd("product.import", { rows, ...more }, who), count = async () => n((await f.one("select count(*) n from trade_products where kind='accessory'")).n);
  await no(() => bring([row("H-1")], {}, p.keeper), /does not allow/); await no(() => bring([]), /1 to 500/); const before = await count();
  const checked = await bring([row("H-1"), row("H-2")], { check: true }); assert.deepEqual([checked.checked, checked.new, checked.errors], [true, 2, []]); assert.equal(await count(), before, "a check saves nothing");
  const bad = await bring([row("H-1"), row("h-1"), row("H-3", { uom: "dozen" }), row("H-4", { hsn_code: "83021" }), row("H-5", { gst_percent: "abc" }), { sku: "H-6", uom: "piece" }, row("OM-2045"), row("LOCK-1")]); assert.deepEqual(bad.errors.map(x => x.row), [2, 3, 4, 5, 6, 7, 8]); assert.equal(await count(), before, "one wrong row keeps the whole list out");
  assert.match(bad.errors.map(x => x.error).join("|"), /list twice\|Choose a listed unit\|Check the HSN code.*\|GST rate must be a number\.\|Name is required\.\|.*is a section, not an accessory\|LOCK-1 is already saved/);
  const done = await bring([row("H-1", { reorder_level: 50, colour: "Black", unit_id: ids.company, is_active: false }), row("H-2", { uom: "kg" })]); assert.deepEqual([done.new, done.changed, done.checked], [2, 0, false]); const saved = await f.one("select * from trade_products where sku='H-1'"); assert.deepEqual([saved.unit_id, saved.is_active, n(saved.reorder_level), saved.colour, saved.uom], [s.unit, true, 50, "Black", "piece"]);
  const again = await bring([{ sku: "lock-1", gst_percent: 12 }], { update: true }); assert.deepEqual([again.new, again.changed], [0, 1]); const lock = await f.one("select * from trade_products where id=$1", [s.lock]); assert.deepEqual([lock.sku, lock.name, n(lock.gst_percent), n(lock.reorder_level)], ["LOCK-1", "Sliding window lock", 12, 10]); assert.match((await bring([{ sku: "LOCK-1", uom: "set" }], { update: true })).errors[0].error, /unit cannot change/);
});

test("OU-T07 the file list shows what is kept and what is missing in the storage, to auditors and the owner of that dealer only", async () => {
  await f.receive(s); const lot = await f.one("select id from trade_lots limit 1"), path = () => `${ids.company}/${lot.id}/${f.nextId()}`, a = path(), b = path(), loose = path();
  await f.seed("insert into storage.objects(bucket_id,name) values('trade-evidence',$1),('trade-evidence',$2)", [a, loose]);
  for (const [storage_path, caption] of [[a, "Bent end"], [b, "Lost photo"]]) await f.cmd("evidence.add", { lot_id: lot.id, storage_path, caption, mime_type: "image/png", sha256: "a".repeat(64), size_bytes: 2048 }, p.warehouse);
  const all = await f.read("files", {}, boss); assert.deepEqual([all.files, n(all.bytes), all.missing, all.loose], [2, 4096, 1, 1]); assert.equal(all.sites[0].files, 2); assert.doesNotMatch(JSON.stringify(all), new RegExp(a), "the place in the storage is not shown");
  assert.deepEqual((await f.read("files", { status: "missing" }, boss)).rows.map(x => x.caption), ["Lost photo"]); assert.deepEqual((await f.read("files", { search: "bent" }, p.auditor)).rows.map(x => [x.caption, x.kept]), [["Bent end", true]]); assert.equal((await f.read("files", {}, p.auditor)).loose, null); await no(() => f.read("files", {}, p.warehouse), /audit or administrator/);
  const o = await f.cmd("dealer.create", { name: "Sharma Aluminium", code: "SA", site_name: "Main store" }); await f.onboard(o.id, { gstin: GSTIN_RJ, name: "Sharma Aluminium" }); const other = await f.read("files", {}, await f.person("sharma", "dealer_admin", o.dealer_id)); assert.deepEqual([other.files, other.loose], [0, 0]);
});
