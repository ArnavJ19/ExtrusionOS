import assert from "node:assert/strict"; import test from "node:test";
import { GSTIN_RJ, createTradeFixture, ids } from "../scripts/lib/trade-fixture.mjs";

// The warehouse floor: rack audits, the rule that every bundle leaving is scanned, and problems reported from the floor.
let f, s, p, boss;
test.before(async () => { f = await createTradeFixture(); }); test.after(async () => { await f?.close(); });
test.beforeEach(async () => { await f.start(); s = await f.setup({ relation: "separate_entity" }); p = f.people; boss = await f.person("dealerboss", "dealer_admin", s.dealer); }); test.afterEach(async () => { await f.rollback(); });
const no = async (work, pattern) => { await f.db.exec("savepoint t"); await assert.rejects(work, e => { assert.match(e.message, pattern); return true; }); await f.db.exec("rollback to savepoint t"); };
const n = Number, tomorrow = async () => (await f.one("select (private.business_today()+1)::text d")).d, other = async () => { const o = await f.cmd("dealer.create", { name: "Sharma Aluminium", code: "SA", site_name: "Main store" }); await f.onboard(o.id, { gstin: GSTIN_RJ, name: "Sharma Aluminium" }); return { ...o, boss: await f.person("sharma", "dealer_admin", o.dealer_id) }; };
const lots = (site = s.ou) => f.all("select l.*, (select token from trade_qr_tokens q where q.kind='lot' and q.ref_id=l.id and q.status='active' limit 1) token from trade_lots l where l.site_id=$1 and l.qty>0 order by l.lot_code", [site]);
/** Three bundles on rack R01 and one on R02. */
const racks = async () => {
  const r1 = await f.cmd("rack.create", { site_id: s.ou, code: "R01", shelves: 1, bins: 2 }), r2 = await f.cmd("rack.create", { site_id: s.ou, code: "R02", shelves: 1, bins: 1 });
  await f.receive(s, { bundles: [{ qty: 20, kg: 95 }, { qty: 20, kg: 95 }, { qty: 20, kg: 95 }, { qty: 20, kg: 95 }] }); const all = await lots(), bin = async code => (await f.one("select id from trade_locations where site_id=$1 and kind='bin' and code like $2 order by code limit 1", [s.ou, `${code}%`])).id, [b1, b2] = [await bin("R01"), await bin("R02")];
  for (const l of all.slice(0, 3)) await f.cmd("lot.move", { lot_id: l.id, location_id: b1 }, p.keeper); await f.cmd("lot.move", { lot_id: all[3].id, location_id: b2 }, p.keeper);
  const rack = code => f.one("select id from trade_locations where site_id=$1 and kind='rack' and code=$2", [s.ou, code]).then(x => x.id);
  return { all: await lots(), r1: await rack("R01"), r2: await rack("R02"), b1, b2, made: [r1, r2] };
};
const rule = on => f.cmd("settings.save", { settings: { scan_every_bundle: on } }, boss);

test("OU-Q01 a rack audit sorts every label into found, missing, misplaced or unknown, and changes no stock", async () => {
  const { all, r1 } = await racks(), before = await f.all("select id, qty, kg, status, location_id from trade_lots order by id");
  const seen = await f.read("audit.rack", { location_id: r1 }, p.keeper); assert.equal(seen.expected.length, 3, "a rack holds what its bins hold"); assert.ok(!("qty" in seen.expected[0]), "no quantity is given away");
  const codes = [`https://x.invalid/s/${all[0].token}`, all[0].lot_code, all[1].lot_code.toLowerCase(), all[3].lot_code, "OLD-LABEL-9", "old-label-9", "  "];
  const a = await f.cmd("audit.rack", { location_id: r1, codes }, p.keeper); assert.deepEqual([a.found, a.missing, a.misplaced, a.unknown], [2, 1, 1, 1], "a code scanned twice counts once");
  const d = await f.read("audit.get", { id: a.id }, p.keeper); assert.equal(d.by, "Trade keeper"); assert.equal(d.expected, 3); assert.deepEqual(d.lines.map(x => x.result), ["missing", "misplaced", "unknown", "found", "found"]); assert.equal(d.lines[0].code, all[2].lot_code); assert.equal(d.lines[0].task, "open"); assert.match(d.lines[1].location, /^R02/);
  assert.deepEqual(await f.all("select id, qty, kg, status, location_id from trade_lots order by id"), before); assert.deepEqual(await f.integrity(), []);
  await no(() => f.db.query("update trade_rack_audits set missing=0"), /append-only|cannot|immutable/i); await no(() => f.db.query("delete from trade_rack_audit_lines"), /append-only|cannot|immutable/i);
});

test("OU-Q02 a missing bundle becomes one task for the store manager; it closes when the bundle turns up and opens again when it is missing again", async () => {
  const { all, r1 } = await racks(), codes = all.slice(0, 2).map(x => x.lot_code), tasks = () => f.all("select * from trade_alerts where event_key='bundle_missing' order by created_at"), rows = async () => (await tasks()).map(x => x.status);
  await f.cmd("audit.rack", { location_id: r1, codes }, p.keeper); await f.cmd("audit.rack", { location_id: r1, codes }, p.keeper); assert.deepEqual(await rows(), ["open"], "two audits, one task"); const [t] = await tasks(); assert.match(t.title, new RegExp(`Find bundle ${all[2].lot_code} \\(not on rack R01\\)`));
  assert.ok(await f.one("select 1 from notifications where recipient_user_id=$1 and entity_reference=$2 and action_link=$3", [p.supervisor, `trade:${t.id}`, `/ims/stock/${all[2].id}`])); assert.ok(!(await f.one("select 1 from notifications where recipient_user_id=$1 and entity_reference=$2", [p.mundka, `trade:${t.id}`])), "the manager of another site is left alone");
  await f.cmd("alert.resolve", { id: t.id, resolution: "Looked everywhere" }, p.supervisor); await f.cmd("audit.rack", { location_id: r1, codes }, p.keeper); assert.deepEqual(await rows(), ["resolved", "open"], "still missing: the work is open again");
  await f.cmd("audit.rack", { location_id: r1, codes: all.slice(0, 3).map(x => x.lot_code) }, p.keeper); assert.deepEqual(await rows(), ["resolved", "resolved"]);
});

test("OU-Q03 an audit needs a floor role at that site, a rack, at most 500 codes, and a clear word for an empty rack; a repeated request audits once", async () => {
  const { all, r1 } = await racks(), body = { location_id: r1, codes: [all[0].lot_code] };
  for (const who of ["seller", "money", "mundka"]) await no(() => f.cmd("audit.rack", body, p[who]), /does not allow/); for (const who of ["counter", "supervisor", "warehouse", "stock"]) await f.cmd("audit.rack", body, p[who]);
  await no(() => f.cmd("audit.rack", { location_id: r1, codes: Array.from({ length: 501 }, (_, i) => `X-${i}`) }, p.keeper), /500 codes/); await no(() => f.cmd("audit.rack", { location_id: r1, codes: [] }, p.keeper), /confirm that the rack is empty/); await no(() => f.cmd("audit.rack", { location_id: r1, codes: "x" }, p.keeper), /not readable/); await no(() => f.cmd("audit.rack", { codes: ["x"] }, p.keeper), /a rack/);
  assert.equal((await f.cmd("audit.rack", { location_id: r1, codes: [], empty: true }, p.keeper)).missing, 3);
  const key = f.nextId(), one = await f.cmd("audit.rack", body, p.keeper, key), again = await f.cmd("audit.rack", body, p.keeper, key); assert.equal(again.id, one.id); assert.equal(again.replayed, true);
  const list = await f.read("audits", {}, p.keeper); assert.equal(list.total, 6); assert.equal((await f.read("audits", { status: "clean" }, p.keeper)).total, 0); assert.equal((await f.read("audits", { search: "counter" }, boss)).total, 1); assert.equal((await f.read("audits", {}, p.mundka)).total, 0);
  await no(() => f.read("audit.rack", { location_id: r1 }, p.mundka), /your site/); await no(() => f.read("audit.get", { id: one.id }, p.mundka), /not available/);
});

test("OU-Q04 another dealer neither sees nor makes an audit or a report here", async () => {
  const { all, r1 } = await racks(), a = await f.cmd("audit.rack", { location_id: r1, codes: [all[0].lot_code] }, p.keeper), pr = await f.cmd("problem.report", { kind: "damaged", lot_id: all[0].id }, p.keeper), o = await other();
  await no(() => f.cmd("audit.rack", { location_id: r1, codes: ["x"] }, o.boss), /rack of this dealer/); await no(() => f.read("audit.get", { id: a.id }, o.boss), /not available/); await no(() => f.read("problem.get", { id: pr.id }, o.boss), /not available/); assert.equal((await f.read("audits", {}, o.boss)).total, 0); assert.equal((await f.read("problems", {}, o.boss)).total, 0);
  await no(() => f.cmd("problem.report", { kind: "damaged", lot_id: all[0].id }, o.boss), /not at your site/); await no(() => f.cmd("problem.report", { kind: "short", site_id: s.ou }, o.boss), /site/); await no(() => f.read("audits", {}, p.outsider), /role|dealer/);
  await no(() => f.cmd("dealer.delete", { unit_id: s.unit, confirm_name: "Om Udyog" }), /Close it instead/);
});

test("OU-Q05 with the scan rule off, sales, transfers and issues go on as before", async () => {
  const { all } = await racks(); const sold = await f.sell(s, { lines: [{ product_id: s.track, length_mm: 5000, qty: 2 }], party_name: "Walk in", payments: [{ mode: "cash", amount: 3363 }], customer_id: undefined }).catch(e => e); assert.ok(sold.id, sold.message);
  assert.equal((await f.one("select data from trade_doc_lines where doc_id=$1", [sold.id])).data.scanned, undefined);
  await f.cmd("issue.post", { lot_id: all[1].id, purpose: "sample", qty: 1, issued_to: "Test lab", reason: "Tensile sample" }, p.warehouse); await no(() => f.cmd("issue.post", { lot_id: all[1].id, purpose: "sample", qty: 1, issued_to: "Test lab", reason: "Tensile sample", scan: all[2].lot_code }, p.warehouse), /not bundle/);
  const t = await f.cmd("transfer.create", { site_id: s.ou, to_site_id: s.mnd, expected_on: await tomorrow(), reason: "Refill", lines: [{ lot_id: all[2].id }] }, p.supervisor); await f.cmd("approval.decide", { id: t.approval_id, approve: true }, p.warehouse); const line = (await f.read("doc.get", { id: t.id }, p.supervisor)).lines[0];
  const x = await f.cmd("transfer.load", { id: t.id, line_id: line.id }, p.supervisor); assert.equal(x.left, 0); assert.equal((await f.one("select data from trade_doc_lines where id=$1", [line.id])).data.scanned, undefined, "ticked by hand, and recorded so");
  await f.cmd("transfer.dispatch", { id: t.id, vehicle: "DL01AB1234", sop: await f.sop("stock_transfer") }, p.supervisor); assert.equal((await f.one("select status from trade_docs where id=$1", [t.id])).status, "in_transit");
});

test("OU-Q06 with the rule on, a sale leaves only with the label of the bundle on each line", async () => {
  const { all } = await racks(); await no(() => f.cmd("settings.save", { settings: { scan_every_bundle: true } }, p.keeper), /does not allow/); await no(() => rule("yes"), /on or off/); await rule(true);
  const line = { product_id: s.track, length_mm: 5000, qty: 2 }, sell = more => f.sell(s, { lines: [{ ...line, ...more }], party_name: "Walk in", payments: [{ mode: "cash", amount: 3363 }] });
  await no(() => sell({}), /Scan the bundle of every line/); await no(() => sell({ lot_id: all[0].id }), new RegExp(`Scan bundle ${all[0].lot_code}`)); await no(() => sell({ lot_id: all[0].id, scan: all[1].lot_code }), /not bundle/); await no(() => sell({ scan: all[0].lot_code }), /Choose the bundle/);
  const d = await sell({ lot_id: all[0].id, scan: `https://x.invalid/s/${all[0].token}` }), row = (await f.read("doc.get", { id: d.id }, p.counter)).lines[0]; assert.equal(row.data.scanned, true); assert.equal(row.data.scanned_by, p.counter); assert.equal(n((await f.lot(all[0].id)).qty), 18); assert.deepEqual(await f.integrity(), []);
});

test("OU-Q07 with the rule on, a transfer is loaded by scanning; hand ticks are refused and a bundle taken off must be scanned again", async () => {
  const { all } = await racks(); await rule(true);
  const t = await f.cmd("transfer.create", { site_id: s.ou, to_site_id: s.mnd, expected_on: await tomorrow(), reason: "Refill", lines: [{ lot_id: all[0].id }, { lot_id: all[1].id, qty: 5 }] }, p.supervisor), leave = async () => f.cmd("transfer.dispatch", { id: t.id, vehicle: "DL01AB1234", sop: await f.sop("stock_transfer") }, p.supervisor), load = (more, who = p.supervisor) => f.cmd("transfer.load", { id: t.id, ...more }, who);
  await no(() => load({ scan: all[0].lot_code }), /not waiting to be loaded/); await f.cmd("approval.decide", { id: t.approval_id, approve: true }, p.warehouse); const [a, b] = (await f.read("doc.get", { id: t.id }, p.supervisor)).lines;
  await no(leave, /Scan bundle/); await no(() => load({ line_id: a.id }), /by hand is switched off/); await no(() => load({ scan: all[2].lot_code }), /not on/); await no(() => load({ scan: all[0].lot_code }, p.mundka), /does not allow/); await no(() => load({ scan: all[0].lot_code }, p.keeper), /does not allow/);
  assert.equal((await load({ scan: all[0].lot_code })).left, 1); assert.equal((await load({ scan: all[0].token })).left, 1, "scanning twice changes nothing"); await no(leave, new RegExp(`Scan bundle ${b.lot_code}`)); await load({ scan: all[1].token ?? b.lot_code });
  await f.cmd("transfer.unload", { id: t.id, line_id: b.id }, p.supervisor); await no(leave, /Scan bundle/); await load({ scan: b.lot_code }); await leave();
  const rows = (await f.read("doc.get", { id: t.id }, p.supervisor)).lines; assert.ok(rows.every(x => x.data.scanned && x.data.loaded_by === "Trade supervisor")); assert.equal(rows[1].id, b.id); assert.deepEqual(await f.integrity(), []); await no(() => load({ scan: all[0].lot_code }), /not waiting/);
});

test("OU-Q08 with the rule on, an issue needs its scan, a repeated request still gives its first answer, and picked orders are on record as scanned", async () => {
  const { all } = await racks(); await rule(true); const issue = { lot_id: all[3].id, purpose: "sample", qty: 1, issued_to: "Test lab", reason: "Tensile sample" };
  await no(() => f.cmd("issue.post", issue, p.warehouse), /Scan bundle/); const key = f.nextId(), one = await f.cmd("issue.post", { ...issue, scan: all[3].lot_code }, p.warehouse, key); await rule(false); await rule(true); assert.equal((await f.cmd("issue.post", { ...issue, scan: all[3].lot_code }, p.warehouse, key)).id, one.id); assert.equal((await f.one("select data from trade_doc_lines where doc_id=$1", [one.id])).data.scanned, true);
  const q = { unit_id: s.unit, site_id: s.ou, customer_id: s.customer, lines: [{ product_id: s.track, length_mm: 5000, qty: 4 }] }, pr = await f.cmd("quote.preview", q, p.seller), o = await f.cmd("order.create", { ...q, fingerprint: pr.fingerprint }, p.seller); if (!(await f.read("doc.get", { id: o.id })).reservations.length) await f.cmd("order.reserve", { id: o.id }, p.seller);
  const doc = await f.read("doc.get", { id: o.id }), res = doc.reservations[0]; await no(async () => f.cmd("order.pick", { reservation_id: res.id, qty: res.qty, sop: await f.sop("material_picking") }, p.keeper), /Bundle code/); await f.cmd("order.pick", { reservation_id: res.id, scan: res.lot_code, qty: res.qty, sop: await f.sop("material_picking") }, p.keeper);
  const inv = await f.cmd("order.invoice", { id: o.id, lines: [{ line_id: doc.lines[0].id, qty: 4 }], payments: [{ mode: "cash", amount: n(doc.grand_total) }], sop: await f.sop("invoice_posting") }, p.seller); assert.equal((await f.one("select data from trade_doc_lines where doc_id=$1 and status<>'charge'", [inv.id])).data.scanned, true);
});

test("OU-Q09 an offline slip proves its scan; one without waits for a person, who names the bundle, and the bill says the scan came later", async () => {
  const { all } = await racks(); await rule(true); assert.equal((await f.read("offline.pack", {}, p.counter)).scan_rule, true);
  const slip = async (no, line) => f.cmd("offline.sale", { site_id: s.ou, slip_no: no, captured_at: new Date(Date.now() - 6e5).toISOString(), amount: 3363, party_name: "Walk in", payments: [{ mode: "cash", amount: 3363 }], lines: [{ product_id: s.track, length_mm: 5000, qty: 2, uom: "piece", ...line }], sop: await f.sop("counter_sale") }, p.counter);
  assert.equal((await slip("OU-OFF-1", { lot_id: all[0].id, scan: all[0].token })).status, "posted");
  const w = await slip("OU-OFF-2", {}); assert.equal(w.status, "review"); assert.match(w.message, /Scan the bundle of every line/); const [row] = (await f.read("offline.slips", { status: "review" }, p.supervisor)).rows; assert.equal(row.lines[0].scanned, false);
  await no(() => f.cmd("offline.retry", { id: w.slip_id }, p.warehouse), /Scan the bundle/); await no(() => f.cmd("offline.retry", { id: w.slip_id, scans: [{ line_no: 1, scan: "NOPE-1" }] }, p.warehouse), /no bundle of this site/); await no(() => f.cmd("offline.retry", { id: w.slip_id, scans: [{ line_no: 2, scan: all[0].lot_code }] }, p.warehouse), /no line 2/); await no(() => f.cmd("offline.retry", { id: w.slip_id, scans: [{ line_no: 1, scan: all[1].lot_code }] }, p.counter), /does not allow/);
  const done = await f.cmd("offline.retry", { id: w.slip_id, scans: [{ line_no: 1, scan: all[1].lot_code }] }, p.warehouse); assert.equal(done.status, "posted"); const data = (await f.one("select data from trade_doc_lines where doc_id=$1", [done.id])).data; assert.deepEqual([data.scanned, data.scanned_late, data.scanned_by], [true, true, p.warehouse]); assert.equal(n((await f.lot(all[1].id)).qty), 18); assert.deepEqual(await f.integrity(), []);
});

test("OU-Q10 anybody at the site reports a problem; the store manager gets the work, the reporter is not told again, and stock stays", async () => {
  const { all } = await racks(), before = await f.all("select id, qty, status from trade_lots order by id"), rep = (body, who = p.seller) => f.cmd("problem.report", body, who);
  await no(() => rep({ kind: "other", lot_id: all[0].id, note: "bad" }), /What is wrong/); await no(() => rep({ kind: "lost", site_id: s.ou }), /kind of problem/i); await no(() => rep({ kind: "damaged", lot_id: all[0].id }, p.mundka), /not at your site/); await no(() => rep({ kind: "short", site_id: s.ou }, p.mundka), /site/); await no(() => rep({ kind: "damaged", code: "NOPE" }), /not at your site/);
  const a = await rep({ kind: "damaged", code: all[0].token, note: "Bent" }), receipt = (await f.one("select id, doc_no from trade_docs where doc_type='receipt' limit 1")), b = await rep({ kind: "short", doc_id: receipt.id }, p.supervisor); await rep({ kind: "other", site_id: s.ou, note: "The gate light is broken" }, p.auditor);
  const list = await f.read("problems", { status: "waiting" }, p.keeper); assert.equal(list.total, 3); assert.deepEqual(list.rows.map(x => x.kind).sort(), ["damaged", "other", "short"]); assert.equal(list.rows.find(x => x.id === a.id).lot_code, all[0].lot_code); assert.equal((await f.read("problems", { kind: "short" }, p.keeper)).rows[0].doc_no, receipt.doc_no); assert.equal((await f.read("problems", {}, p.mundka)).total, 0);
  const told = async id => (await f.all("select recipient_user_id u, action_link from notifications n join trade_alerts a on n.entity_reference='trade:'||a.id where a.alert_key=$1", [`problem:${id}`])); assert.ok((await told(a.id)).some(x => x.u === p.supervisor && x.action_link === `/ims/problems/${a.id}`)); assert.ok(!(await told(b.id)).some(x => x.u === p.supervisor), "the reporter knows"); assert.ok((await told(b.id)).some(x => x.u === p.warehouse));
  const alert = await f.one("select id from trade_alerts where alert_key=$1", [`problem:${a.id}`]); await f.cmd("alert.resolve", { id: alert.id, resolution: "Moved to the damaged area" }, p.supervisor); const done = await f.read("problem.get", { id: a.id }, p.seller); assert.deepEqual([done.status, done.resolution, done.closed_by], ["resolved", "Moved to the damaged area", "Trade supervisor"]);
  assert.deepEqual(await f.all("select id, qty, status from trade_lots order by id"), before); await no(() => f.db.query("update trade_problems set note='x'"), /append-only|cannot|immutable/i);
});

test("OU-Q11 a photo belongs to the report and opens only for people of that site", async () => {
  await racks(); const { id } = await f.cmd("problem.report", { kind: "other", site_id: s.ou, note: "Water on the floor" }, p.keeper), file = (ref, more = {}) => ({ problem_id: id, storage_path: `${ids.company}/${ref}/${crypto.randomUUID()}`, mime_type: "image/jpeg", sha256: "a".repeat(64), size_bytes: 1000, caption: "Near the door", ...more });
  await no(() => f.cmd("evidence.add", file(f.nextId()), p.keeper), /does not belong/); await no(() => f.cmd("evidence.add", file(id), p.mundka), /not available/); const e = await f.cmd("evidence.add", file(id), p.keeper); const d = await f.read("problem.get", { id }, p.keeper); assert.equal(d.evidence.length, 1); assert.equal(d.photos, 1);
  const list = await f.read("files", { search: d.rows?.[0]?.problem_no ?? d.problem_no ?? "PR" }, p.auditor); assert.deepEqual(list.rows.map(x => [x.problem_id, x.caption, x.site]), [[id, "Near the door", "Om Udyog counter"]]); assert.match(list.rows[0].problem_no, /PR/);
  assert.match((await f.read("evidence.file", { id: e.id }, p.supervisor)).path, new RegExp(id)); await no(() => f.read("evidence.file", { id: e.id }, p.mundka), /not available/); const o = await other(); await no(() => f.read("evidence.file", { id: e.id }, o.boss), /not found|not available|role|access|dealer/i); await no(() => f.cmd("evidence.add", file(id), o.boss), /not available/);
});
