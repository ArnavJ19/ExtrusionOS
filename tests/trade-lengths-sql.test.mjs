import assert from "node:assert/strict"; import test from "node:test";
import { GSTIN_RJ, createTradeFixture, ids } from "../scripts/lib/trade-fixture.mjs";

// A minimum for one length at one site, and a stock count of one category.
let f, s, p;
test.before(async () => { f = await createTradeFixture(); }); test.after(async () => { await f?.close(); });
test.beforeEach(async () => { await f.start(); s = await f.setup({ relation: "separate_entity" }); p = f.people; }); test.afterEach(async () => { await f.rollback(); });
const no = async (work, pattern) => { await f.db.exec("savepoint t"); await assert.rejects(work, e => { assert.match(e.message, pattern); return true; }); await f.db.exec("rollback to savepoint t"); }, n = Number;
const level = (more = {}, who = p.warehouse, key) => f.cmd("level.save", { site_id: s.ou, product_id: s.track, length_mm: 5000, min_qty: 10, ...more }, who, key), refill = async (who = p.warehouse) => (await f.read("refill", {}, who)).rows;
const sharma = async () => { const x = await f.cmd("dealer.create", { name: "Sharma Aluminium", code: "SA", site_name: "Main store" }); await f.onboard(x.id, { gstin: GSTIN_RJ, name: "Sharma Aluminium" }); return { ...x, admin: await f.person("sharma", "dealer_admin", x.dealer_id) }; };

test("OU-AE1 a site short of one length is offered whole pieces of that length from a site that can spare them", async () => {
  await f.receive(s, { bundles: [{ qty: 4, kg: 19 }] }); await f.receive(s, { site: s.mnd, bundles: [{ qty: 40, kg: 190 }] }); const key = f.nextId();
  await level({ min_qty: 10, fill_to: 30 }, p.warehouse, key); await level({ min_qty: 10, fill_to: 30 }, p.warehouse, key); assert.equal((await f.all("select 1 from trade_length_levels")).length, 1);
  const [row, ...rest] = await refill(); assert.equal(rest.length, 0); assert.deepEqual([row.uom, n(row.length_mm), n(row.free), n(row.wanted), row.from_site, n(row.spare)], ["pcs", 5000, 4, 26, "Mundka warehouse", 40]);
  await level({ site_id: s.mnd, min_qty: 40 }); assert.equal((await refill())[0].from_site, null, "nobody is emptied to fill another"); await level({ length_mm: 4000, min_qty: 5 }); assert.deepEqual((await refill()).map(x => [n(x.length_mm), n(x.free)]), [[4000, 0], [5000, 4]], "each length for itself");
  const seen = (await f.read("product.get", { id: s.track }, p.warehouse)).length_levels; assert.deepEqual(seen.filter(x => x.site_id === s.ou).map(x => [n(x.length_mm), n(x.min_qty), n(x.free)]), [[4000, 5, 0], [5000, 10, 4]]);
  await level({ length_mm: 4000, min_qty: 0 }); await level({ min_qty: 4 }); assert.equal((await refill()).length, 0, "enough"); assert.ok((await f.all("select 1 from activity_logs where table_name='trade_length_levels'").catch(() => [1])).length);
});
test("OU-AE2 a reserved piece is not free; bad entries, other roles, other sites and other dealers are refused", async () => {
  await f.receive(s, { bundles: [{ qty: 20, kg: 95 }] }); await level(); assert.equal((await refill()).length, 0); await f.cmd("order.create", { site_id: s.ou, customer_id: s.customer, lines: [{ product_id: s.track, length_mm: 5000, qty: 12, uom: "piece" }] }, p.seller); assert.equal(n((await refill())[0].free), 8);
  await no(() => level({ min_qty: 2.5 }), /whole pieces/); await no(() => level({ fill_to: 30.5 }), /whole pieces/); await no(() => level({ fill_to: 5 }), /Fill up to/); await no(() => level({ length_mm: 0 }), /Length/); await no(() => level({ product_id: s.lock }), /Only a section/);
  for (const who of ["counter", "auditor", "seller"]) await no(() => level({}, p[who]), /does not allow/); await no(() => level({}, p.mundka), /does not allow|another site|Choose|not available/i);
  const x = await sharma(); await no(() => level({}, x.admin), /not|Choose/i); assert.equal((await refill(x.admin)).length, 0); assert.equal(await f.read("product.get", { id: s.track }, x.admin), null);
});
test("OU-AE3 one category can be counted; the rest of the site stays out of it", async () => {
  await f.receive(s, { bundles: [{ qty: 20, kg: 95 }] }); await f.seed("update trade_products set category='Sliding' where id=$1", [s.track]);
  assert.deepEqual((await f.read("count.plans", {}, p.keeper)).categories.includes("Sliding"), true);
  const open = (more = {}, who = p.keeper) => f.cmd("count.open", { site_id: s.ou, scope: "category", category: "sliding", blind: false, ...more }, who); await no(() => open({ category: "Curtain wall" }), /no stock in this scope/); await no(() => open({ category: "" }), /Category/); await no(() => open({ scope: "colour" }), /Choose what to count/); await no(() => open({}, p.seller), /does not allow/);
  const c = await open(), d = await f.read("doc.get", { id: c.id }, p.keeper); assert.equal(d.data.category, "sliding"); assert.deepEqual(d.lines.map(l => [l.sku, n(l.qty)]), [["OM-2045", 20]]); await f.cmd("count.record", { id: c.id, line_id: d.lines[0].id, qty: 20 }, p.keeper); await f.cmd("count.submit", { id: c.id, sop: await f.sop("stock_reconciliation") }, p.keeper);
  const x = await sharma(); await no(() => f.read("doc.get", { id: c.id }, x.admin), /./); await no(() => open({}, x.admin), /not|Choose/i);
});
test("OU-AE5 the rest of a count as recorded never replaces what somebody wrote down, and is refused where the quantity is hidden", async () => {
  await f.receive(s, { bundles: [{ qty: 20, kg: 95 }, { qty: 20, kg: 95 }] }); const open = blind => f.cmd("count.open", { site_id: s.ou, scope: "full", blind }, p.keeper), c = await open(false), get = async () => (await f.read("doc.get", { id: c.id }, p.supervisor)).lines, [a, b] = await get();
  const rest = (l, who = p.supervisor, id = c.id, more = {}) => f.cmd("count.record", { id, line_id: l.id, qty: 20, rest: true, note: "Seen and as recorded", ...more }, who);
  await f.cmd("count.record", { id: c.id, line_id: a.id, qty: 17 }, p.keeper); assert.equal((await rest(a)).kept, true, "the page of the second person was old"); assert.equal((await rest(b, p.supervisor, c.id, { qty: 3 })).kept, undefined);
  const now = await get(), of = l => now.find(x => x.id === l.id).data; assert.equal(n(of(a).counted_qty), 17); assert.equal(n(of(b).counted_qty), 20, "the quantity comes from the system"); assert.equal(of(b).counted_by, p.supervisor); assert.equal((await rest(b)).kept, true, "a second press changes nothing"); await no(() => rest(b, p.seller), /does not allow/);
});
test("OU-AE6 in a blind count nobody can record the rest unseen", async () => {
  await f.receive(s, { bundles: [{ qty: 20, kg: 95 }] }); const c = await f.cmd("count.open", { site_id: s.ou, scope: "full", blind: true }, p.keeper), l = (await f.read("doc.get", { id: c.id }, p.keeper)).lines[0];
  await no(() => f.cmd("count.record", { id: c.id, line_id: l.id, qty: 1, rest: true }, p.keeper), /every bundle is counted/); const x = await sharma(); await no(() => f.cmd("count.record", { id: c.id, line_id: l.id, qty: 1, rest: true }, x.admin), /./);
});
test("OU-AE4 a dealer that recorded nothing but a minimum can still be deleted; the table is closed to every login", async () => {
  const x = await f.cmd("dealer.create", { name: "Typing Mistake", code: "TM", site_name: "Store" }); await f.seed("update trade_units set onboarded_at=now() where id=$1", [x.id]); const site = (await f.one("select id from trade_sites where unit_id=$1", [x.id])).id, pr = await f.cmd("product.save", { unit_id: x.id, profile_id: ids.profile2, hsn_code: "7604", gst_percent: 18, standard_lengths_mm: [5000] });
  await f.cmd("level.save", { unit_id: x.id, site_id: site, product_id: pr.id, length_mm: 5000, min_qty: 10 }); assert.equal((await f.all("select 1 from trade_length_levels where unit_id=$1", [x.id])).length, 1);
  await f.cmd("dealer.delete", { unit_id: x.id, confirm_name: "Typing Mistake" }); assert.equal((await f.all("select 1 from trade_length_levels where unit_id=$1", [x.id])).length, 0);
  assert.equal((await f.one("select count(*)::int n from pg_class c where c.relname='trade_length_levels' and c.relrowsecurity and not has_table_privilege('authenticated', c.oid, 'select') and not has_table_privilege('service_role', c.oid, 'select')")).n, 1);
});
