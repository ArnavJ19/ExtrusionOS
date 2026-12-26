import assert from "node:assert/strict"; import test from "node:test";
import { GSTIN_RJ, createTradeFixture, ids } from "../scripts/lib/trade-fixture.mjs";
import { runDelivery } from "../lib/communications/delivery.ts"; import { readyText } from "../lib/trade/message-text.ts";

// Telling the customer that the order is ready, and alerts on the phones of dealer staff.
let f, s, p, boss;
test.before(async () => { f = await createTradeFixture(); }); test.after(async () => { await f?.close(); });
test.beforeEach(async () => { await f.start(); s = await f.setup({ relation: "separate_entity" }); p = f.people; boss = await f.person("dealerboss", "dealer_admin", s.dealer); }); test.afterEach(async () => { await f.rollback(); });
const no = async (work, pattern) => { await f.db.exec("savepoint t"); await assert.rejects(work, e => { assert.match(e.message, pattern); return true; }); await f.db.exec("rollback to savepoint t"); };
const wa = async (command, payload = {}) => (await f.db.query("select public.trade_message_worker($1,$2::jsonb) r", [command, JSON.stringify(payload)])).rows[0].r;
const line = qty => ({ product_id: s.track, length_mm: 5000, qty, uom: "piece" }), outbox = () => f.all("select * from trade_outbox where kind='ready' order by created_at");
const allow = async (on = true) => { await f.cmd("message.rule", { unit_id: s.unit, kind: "ready", template: "dealer_ready", language: "en", approved: true }); if (on) await f.cmd("message.rule", { kind: "ready", enabled: true }, boss); };
const order = async (qty = 10, more = {}) => f.cmd("order.create", { site_id: s.ou, customer_id: s.customer, lines: [line(qty)], ...more }, p.seller);
/** Picks the reserved bundles of an order as the storekeeper. */
const pick = async o => { const d = await f.read("doc.get", { id: o.id }, p.keeper); for (const r of d.reservations.filter(x => x.status === "active")) await f.cmd("order.pick", { reservation_id: r.id, scan: r.lot_code, qty: r.qty, sop: await f.sop("material_picking") }, p.keeper); };
const tell = (id, who = p.keeper) => f.read("order.tell", { id }, who);

test("OU-J01 an order is ready when everything still to deliver is picked; whoever tells the customer is on record", async () => {
  await f.receive(s, { bundles: [{ qty: 20, kg: 95 }] }); const o = await order(); let i = await tell(o.id); assert.deepEqual([i.ready, i.told], [false, null]); await no(() => f.cmd("order.told", { id: o.id, channel: "whatsapp" }, p.keeper), /is not ready yet: pick everything first/);
  await pick(o); i = await tell(o.id); assert.equal(i.ready, true); assert.ok(i.ready_at); assert.equal(i.phone, "919810000001"); assert.deepEqual(i.lines.map(x => [x.sku, Number(x.qty)]), [["OM-2045", 10]]); assert.equal(i.dealer, "Om Udyog (synthetic)");
  const text = readyText(i); assert.match(text, new RegExp(`Your order ${o.doc_no} is ready`)); assert.match(text, /तैयार है/); assert.match(text, /OM-2045 × 10 pcs \(5 m\)/); assert.doesNotMatch(text, /₹|Rs/);
  await no(() => f.cmd("order.told", { id: o.id, channel: "pigeon" }, p.keeper), /Choose WhatsApp, phone or in person/); const key = f.nextId(); await f.cmd("order.told", { id: o.id, channel: "phone" }, p.keeper, key); await f.cmd("order.told", { id: o.id, channel: "phone" }, p.keeper, key);
  i = await tell(o.id, p.seller); assert.deepEqual([i.told.by_name, i.told.channel], ["Trade keeper", "phone"]); assert.ok(i.told.at); assert.ok(!("by" in i.told)); assert.equal((await f.all("select 1 from trade_docs where data ? 'told'")).length, 1);
  const seen = (await f.read("doc.get", { id: o.id }, p.seller)).data.communications; assert.deepEqual(seen.map(x => [x.what, x.channel, x.by_name]), [["Order ready", "phone", "Trade keeper"]], "once, though asked twice"); assert.equal((await outbox()).length, 0, "no rule, no message by itself");
});
test("OU-J02 roles without this work, another site and another dealer neither see nor record it", async () => {
  await f.receive(s, { bundles: [{ qty: 20, kg: 95 }] }); const o = await order(); await pick(o);
  for (const who of ["auditor", "buyer", "mundka"]) { await no(() => tell(o.id, p[who]), /does not allow|another site|not found|Choose/i); await no(() => f.cmd("order.told", { id: o.id, channel: "phone" }, p[who]), /does not allow|another site|not found|Choose/i); }
  const x = await f.cmd("dealer.create", { name: "Sharma Aluminium", code: "SA", site_name: "Main store" }); await f.onboard(x.id, { gstin: GSTIN_RJ, name: "Sharma Aluminium" }); const sharma = await f.person("sharma", "dealer_admin", x.dealer_id);
  await no(() => tell(o.id, sharma), /not|Choose/i); await no(() => f.cmd("order.told", { id: o.id, channel: "phone" }, sharma), /not|Choose/i); await no(() => tell(o.id, p.outsider), /./); assert.equal((await tell(o.id)).told, null);
});
test("OU-J03 the automatic message needs template, rule and consent, goes once per delivery and not to someone who was told", async () => {
  await f.receive(s, { bundles: [{ qty: 60, kg: 285 }] }); await no(() => f.cmd("message.rule", { kind: "ready", enabled: true }, boss), /approved WhatsApp template first/); await allow(false); let o = await order(); await pick(o); assert.equal((await outbox()).length, 0, "the dealer's rule is off");
  await f.cmd("message.rule", { kind: "ready", enabled: true }, boss); o = await order(); await pick(o); assert.equal((await outbox()).length, 0, "no consent"); await f.cmd("message.consent", { id: s.customer, ok: true, note: "Agreed at the counter" }, p.counter);
  o = await order(); assert.equal((await outbox()).length, 0, "not before it is picked"); await pick(o); let q = await outbox(); assert.equal(q.length, 1); assert.equal(q[0].requested_by, null); const [m] = await wa("claim"); assert.deepEqual([m.template, m.phone, m.document], ["dealer_ready", "919810000001", null]); assert.deepEqual(m.params, [m.params[0], `Order ${o.doc_no}`, "Om Udyog counter", "Om Udyog (synthetic)"]);
  await wa("mark", { id: m.id, ok: true, provider_ref: "wamid.7" }); const i = await tell(o.id); assert.equal(i.told.channel, "whatsapp"); assert.equal(i.told.by_name, undefined); assert.deepEqual(await wa("claim"), []);
  const o2 = await order(); await pick(o2); await f.cmd("order.told", { id: o2.id, channel: "in_person" }, p.keeper); assert.deepEqual(await wa("claim"), []); q = await outbox(); assert.equal(q[1].status, "cancelled"); assert.match(q[1].error, /already told/);
  const o3 = await order(); await pick(o3); await wa("inbound", { from: "919810000001", body: "STOP" }); assert.deepEqual(await wa("claim"), []); assert.match((await outbox())[2].error, /does not want/); assert.equal((await tell(o3.id)).stopped, true);
});
test("OU-J04 a person sends it from the dealer's number; it stops when the order is collected first", async () => {
  await allow(false); await f.cmd("message.consent", { id: s.customer, ok: true, note: "Agreed" }, p.counter); await f.receive(s, { bundles: [{ qty: 60, kg: 285 }] }); const o = await order(); await no(() => f.cmd("message.send", { id: o.id, ready: true }, p.keeper), /collected or changed/); await pick(o);
  await no(() => f.cmd("message.send", { id: o.id, ready: true }, p.auditor), /does not allow/); await f.cmd("message.send", { id: o.id, ready: true }, p.keeper); await no(() => f.cmd("message.send", { id: o.id, ready: true }, p.keeper), /already on its way/); await no(() => f.cmd("message.send", { id: o.id }, p.keeper), /does not allow/);
  const [m] = await wa("claim"); await wa("mark", { id: m.id, ok: true, provider_ref: "wamid.8" }); assert.equal((await tell(o.id)).told.by_name, "Trade keeper"); assert.equal((await f.read("message.rules", {}, boss)).rows.map(x => x.kind).join(), "quote,order,ready,invoice,payment,reminder,followup");
});

// ---- phones
const KEYS = { p256dh: "B".repeat(87), auth: "a".repeat(22) }, at = n => `https://fcm.googleapis.com/fcm/send/device-${n}`;
const on = (n, who, more = {}) => f.cmd("push.on", { endpoint: at(n), ...KEYS, user_agent: "Mozilla/5.0 (Linux; Android 15) Chrome/140", ...more }, who);
const admin = { rpc: async (fn, a) => { try { return { data: (await f.asService(`select public.${fn}($1,$2::jsonb) r`, [a.p_command, JSON.stringify(a.p_payload)]))[0].r, error: null }; } catch (e) { return { data: null, error: { message: e.message } }; } } };
/** The real delivery code with a stand-in for the browsers' push services. */
const deliver = async (answer = () => ({ ok: true, status: 201 })) => { const sent = []; const r = await runDelivery(admin, { appUrl: "https://app.invalid", sendEmail: null, sendWhatsApp: null, reportSheet: () => null, sendPush: async (sub, message, urgency) => { const a = answer(sub); sent.push({ to: sub.endpoint.split("-").at(-1), ...message, urgency, ok: a.ok }); return a; } }); assert.deepEqual(r.errors, []); return sent; };
const fan = async () => { await f.db.exec("select private.fs_notifications_fanout(500)"); await f.db.exec("update notification_deliveries set next_attempt_at = now() - interval '1 minute' where state='queued'"); return f.all("select d.*, n.notification_type kind from notification_deliveries d join notifications n on n.id=d.notification_id where d.channel='push'"); };
const notice = (who, unitRef, more = {}) => f.db.query("insert into notifications(company_id, recipient_user_id, notification_type, severity, title, body, action_link, condition_key, entity_reference) values ($1,$2,$3,$4,$5,$6,'/ims/alerts',$7,$8)", [ids.company, who, more.type ?? "trade_task", more.severity ?? "warning", more.title ?? "For you: Raman Traders owes 5,900", "Rs 5,900 of Raman", `k:${f.nextId()}`, unitRef]);

test("OU-J05 an alert rings only on the phones of the person it is for, without amounts or names, and once", async () => {
  await on(1, boss); await on(2, p.keeper, { lang: "hi" }); await on(3, p.counter); await notice(p.keeper, `trade_unit:${s.unit}`); let rows = await fan(); assert.deepEqual(rows.map(x => [x.user_id, x.state]), [[p.keeper, "queued"]]); await fan();
  const sent = await deliver(); assert.deepEqual(sent.map(x => [x.to, x.title, x.url]), [["2", "आपको काम दिया गया", "/ims/alerts"]]); assert.doesNotMatch(JSON.stringify(sent), /Raman|5,900/); assert.deepEqual(await deliver(), []); assert.ok((await f.read("push", {}, p.keeper)).rows[0].last);
  assert.deepEqual((await f.read("push", {}, p.counter)).rows.length, 1); assert.doesNotMatch(JSON.stringify(await f.read("push", {}, boss)), /device-|BBBB/, "the address and the keys never come back");
});
test("OU-J06 nothing for a stopped login, a closed dealer, another dealer's alert, or a notice that is not the dealer's", async () => {
  const x = await f.cmd("dealer.create", { name: "Sharma Aluminium", code: "SA", site_name: "Main store" }); await f.onboard(x.id, { gstin: GSTIN_RJ, name: "Sharma Aluminium" }); const sharma = await f.person("sharma", "dealer_admin", x.dealer_id); await on(1, boss); await on(2, sharma); await on(3, p.keeper);
  await notice(sharma, `trade_unit:${s.unit}`); await notice(boss, "invoice:5", { type: "invoice_overdue" }); await notice(boss, "trade:not-a-number"); await notice(p.outsider ?? ids.owner, `trade_unit:${s.unit}`); assert.equal((await fan()).length, 0);
  await notice(p.keeper, `trade_unit:${s.unit}`); assert.equal((await fan()).length, 1); await f.seed("update app_users set is_active=false where id=$1", [p.keeper]); assert.deepEqual(await deliver(), [], "checked again when it leaves"); await f.seed("update app_users set is_active=true where id=$1", [p.keeper]);
  await f.db.exec("delete from notification_deliveries"); await f.seed("update trade_units set is_active=false, closed_at=now() where id=$1", [s.unit]); await notice(boss, `trade_unit:${s.unit}`); assert.equal((await fan()).length, 0);
});
test("OU-J07 a phone belongs to the person signed in on it, is switched off by them only, and a dead one is removed", async () => {
  await no(() => f.cmd("push.on", { endpoint: "https://169.254.169.254/latest/meta-data", ...KEYS }, boss), /not known here/); await no(() => f.cmd("push.on", { endpoint: "https://fcm.googleapis.com.evil.example/xxxxxxxx", ...KEYS }, boss), /not known here/); await no(() => f.cmd("push.on", { endpoint: "http://fcm.googleapis.com/fcm/send/aaaaaaa", ...KEYS }, boss), /not known here/); await no(() => on(1, boss, { auth: "x" }), /keys of this phone/);
  await on(1, p.counter); await on(1, p.keeper); assert.equal((await f.read("push", {}, p.counter)).rows.length, 0, "a shared phone follows the person"); const [mine] = (await f.read("push", {}, p.keeper)).rows; await f.cmd("push.off", { id: mine.id }, p.counter); await f.cmd("push.off", { endpoint: at(1) }, boss); assert.equal((await f.read("push", {}, p.keeper)).rows.length, 1, "not somebody else's phone");
  await on(2, p.keeper); await notice(p.keeper, `trade_unit:${s.unit}`); await fan(); const sent = await deliver(x => x.endpoint === at(1) ? { ok: false, status: 410, gone: true } : { ok: true, status: 201 }); assert.equal(sent.length, 2); assert.equal((await f.read("push", {}, p.keeper)).rows.length, 1); await f.cmd("push.off", { endpoint: at(2) }, p.keeper); assert.equal((await f.read("push", {}, p.keeper)).rows.length, 0);
  await notice(p.keeper, `trade_unit:${s.unit}`); assert.equal((await fan()).filter(x => x.state === "queued").length, 0, "no phone, nothing queued"); for (let i = 10; i < 22; i++) await on(i, boss); assert.equal((await f.read("push", {}, boss)).rows.length, 10, "at most ten phones"); await no(() => f.asUser("select * from web_push_subscriptions", [], boss).then(r => { if (r.length) throw new Error("permission leak"); throw new Error("permission denied"); }), /permission denied/);
});
test("OU-J08 a real alert of the floor reaches the phone with its fixed name and site; at night only a critical one rings", async () => {
  const who = p.salesboss; await on(1, who); await on(2, p.keeper); await f.receive(s); const a = await f.one("select id from trade_alert_rules where unit_id=$1 and event_key='stockout'", [s.unit]); assert.ok(a); await f.db.query("select private.trade_alert(row($1,$2,'System','system',true,$3,false,true)::private.trade_ctx, 'stockout', $4, null, 'OM-2045 ran out for Raman, Rs 900', 'x', 'k1')", [ids.company, ids.owner, s.unit, s.ou]);
  await f.db.exec("select private.fs_notifications_fanout(500)"); const d = await f.all("select extract(hour from x.next_attempt_at at time zone 'Asia/Kolkata')::int h, x.next_attempt_at <= now() soon, extract(hour from now() at time zone 'Asia/Kolkata')::int as now_hour from notification_deliveries x where x.channel='push' and x.user_id=$1", [who]); assert.equal(d.length, 1); if (d[0].now_hour >= 21 || d[0].now_hour < 7) assert.equal(d[0].h, 7); else assert.equal(d[0].soon, true);
  await fan(); const sent = await deliver(); assert.deepEqual(sent.filter(x => x.to === "1").map(x => [x.title, x.body]), [["Stock ran out", "Om Udyog counter"]]); await notice(who, `trade_unit:${s.unit}`, { severity: "critical" }); await f.db.exec("select private.fs_notifications_fanout(500)"); assert.equal((await deliver()).length, 1);
});
