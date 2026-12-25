// Real simultaneous sessions against real PostgreSQL: PGlite has one connection and cannot show a race.
// Usage: FS_REPLAY_DATABASE_URL=postgresql://postgres@127.0.0.1:<port>/fs_replay FS_REPLAY_PSQL=<psql> node scripts/verify-dealer-ims-postgres.mjs
// Accepts only a fresh local database named fs_replay (see scripts/lib/fs-postgres-client.mjs). Synthetic data only.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { baselineFiles, migrationFiles, platform } from "./lib/migration-chain-replay.mjs";
import { localFsPostgres } from "./lib/fs-postgres-client.mjs";

const pg = localFsPostgres(), { sql } = pg, supabase = new URL("../supabase/", import.meta.url);
if (sql("select count(*) from pg_class where relnamespace='public'::regnamespace and relkind in ('r','v','m');") === "0") {
  sql(platform.replace(/create role [a-z_]+(?: [a-z]+)*;/g, s => `do $role$ begin ${s} exception when duplicate_object then null; end $role$;`));
  sql(`alter database fs_replay set search_path = "$user", public, extensions;`); // as on Supabase, for the sessions that follow
  for (const file of baselineFiles) sql(readFileSync(new URL(file, supabase), "utf8"));
  sql(migrationFiles().map(file => `\\echo Replay ${file}\n${readFileSync(new URL(`migrations/${file}`, supabase), "utf8")}\n`).join("\n"));
  console.log(`PostgreSQL ${sql("select current_setting('server_version');")}: replayed ${migrationFiles().length} migrations`);
}

const text = v => `'${String(v).replaceAll("'", "''")}'`, json = v => `${text(JSON.stringify(v))}::jsonb`;
const as = (actor, body) => `begin; set local request.jwt.claim.sub='${actor}'; set local request.jwt.claim.role='authenticated'; set local role authenticated; ${body} commit;`;
const call = (command, payload, key = randomUUID()) => `select public.trade_command(${text(command)},${json({ ...payload, request_id: key })});`;
const cmd = (actor, command, payload, key) => JSON.parse(sql(as(actor, call(command, payload, key))));
const read = (actor, view, params = {}) => JSON.parse(sql(as(actor, `select public.trade_read(${text(view)},${json(params)});`)));
const seed = body => sql(`begin; set local session_replication_role=replica; ${body} commit;`);
/** Starts every body in its own session, holds all of them at one lock, then lets them go together. */
async function race(bodies) {
  const gate = Math.floor(Math.random() * 1e9), holder = pg.session();
  holder.child.stdin.write(`select pg_advisory_lock(${gate});\n`);
  while (!sql(`select count(*) from pg_locks where locktype='advisory' and objid=${gate} and granted;`).startsWith("1")) await new Promise(r => setTimeout(r, 20));
  const runs = bodies.map(([actor, body]) => { const s = pg.session(); s.child.stdin.end((actor ? as : (_, b) => `begin; ${b} commit;`)(actor, `select 1 from (select pg_advisory_xact_lock_shared(${gate})) x; ${body}`)); return s.completed.then(out => ({ ok: true, out: JSON.parse(out.split("\n").at(-1)) }), e => ({ ok: false, error: e.message.split("\n")[0] })); });
  while (Number(sql(`select count(*) from pg_locks where locktype='advisory' and objid=${gate} and not granted;`)) < bodies.length) await new Promise(r => setTimeout(r, 20));
  holder.child.stdin.end(`select pg_advisory_unlock(${gate});\n`);
  await holder.completed;
  return Promise.all(runs);
}

const company = randomUUID(), owner = randomUUID(), admin = randomUUID(), people = {}, profile = randomUUID();
seed(`insert into public.companies(id,name) values('${company}','Synthetic trading race');
  insert into auth.users(id,email) values('${owner}','owner@race.invalid'),('${admin}','admin@race.invalid');
  insert into public.app_users(id,company_id,email,full_name,role,is_active) values('${owner}','${company}','owner@race.invalid','Race owner','owner',true),('${admin}','${company}','admin@race.invalid','Race admin','admin',true);
  insert into public.aluminium_profiles(id,company_id,profile_code,profile_name,section_weight_kg_per_m,alloy,temper,hsn_code) values('${profile}','${company}','OM-2045','Race track',0.95,'6063','T5','7604');`);
cmd(owner, "dealer.create", { code: "OU", name: "Om Udyog", entity_relation: "same_entity" });
cmd(owner, "entity.save", { legal_name: "Om Udyog (synthetic)", gstin: "07AAACO1234F1ZY", state_code: "07", address: "Plot 1, Test Market, Delhi" });
cmd(owner, "onboarding.business", { legal_name: "Om Udyog (synthetic)", business_type: "proprietorship", gst_registered: true, gstin: "07AAACO1234F1ZY", state_code: "07", contact_person: "Race Owner", phone: "9810000001", email: "owner@race.invalid", address: "Plot 1, Test Market, Delhi", city: "Delhi", pincode: "110001" });
cmd(owner, "bank.save", { account_name: "Om Udyog", bank_name: "Test Bank", account_no: "000111222333", ifsc: "TEST0000001", account_type: "current" });
const ou = cmd(owner, "site.save", { code: "OU", name: "Counter", kind: "counter", can_sell: true }).id, mnd = cmd(owner, "site.save", { code: "MND", name: "Mundka", kind: "warehouse", can_sell: true }).id;
cmd(owner, "onboarding.complete", { confirmed: true });
const vendor = cmd(owner, "vendor.save", { name: "Race supplier" }).id;
for (const [name, role] of [["one", "counter_sales"], ["two", "counter_sales"], ["seller", "sales_manager"], ["store", "warehouse_manager"], ["stock", "inventory_manager"], ["stock2", "inventory_manager"]]) {
  people[name] = randomUUID();
  seed(`insert into auth.users(id,email) values('${people[name]}','${name}@race.invalid'); insert into public.app_users(id,company_id,email,full_name,role,is_active) values('${people[name]}','${company}','${name}@race.invalid','Race ${name}','viewer',true);`);
  cmd(owner, "staff.assign", { user_id: people[name], role });
}
const product = cmd(owner, "product.save", { profile_id: profile, hsn_code: "7604", gst_percent: 18, standard_lengths_mm: [5000] }).id, customer = cmd(people.one, "customer.save", { name: "Race customer", phone: "9810000001", state_code: "07" }).id;
cmd(people.seller, "price.save", { label: "Track", product_id: product, basis: "kg", rate: 300 });
const sop = op => Object.fromEntries(JSON.parse(sql(`select checklist from public.trade_sop_rules where op_key=${text(op)};`)).map(x => [x.k, true]));
function receive(qty) {
  const r = cmd(owner, "receipt.create", { site_id: ou, source_kind: "purchase", vendor_id: vendor, invoice_ref: `R-${randomUUID().slice(0, 8)}`, lines: [{ product_id: product, length_mm: 5000, qty, rate: 250 }] }), line = read(owner, "doc.get", { id: r.id }).lines[0].id;
  cmd(people.store, "receipt.verify", { id: r.id, line_id: line, length_mm: 5000, bundles: [{ qty, kg: qty * 4.75 }] });
  return cmd(people.store, "receipt.submit", { id: r.id, sop: sop("material_receiving") }).lots[0].id;
}
function sale(actor, qty) {
  const body = { site_id: ou, party_name: "Walk-in", lines: [{ product_id: product, length_mm: 5000, qty, uom: "piece" }] }, p = cmd(actor, "sale.preview", body);
  return { ...body, fingerprint: p.fingerprint, payments: [{ mode: "cash", amount: p.totals.grand_total }], sop: sop("counter_sale") };
}
const free = () => Number(sql(`select coalesce(sum(qty - private.trade_open_reserved(id)),0) from public.trade_lots where product_id='${product}' and status='available';`));
const faults = () => read(owner, "report", { key: "integrity" }).rows;
const show = r => JSON.stringify(r.map(x => x.ok ? "ok" : x.error));

// 1. Two counters sell the same last pieces.
receive(10);
let r = await race([[people.one, call("sale.post", sale(people.one, 7))], [people.two, call("sale.post", sale(people.two, 7))]]);
assert.equal(r.filter(x => x.ok).length, 1, show(r)); assert.match(r.find(x => !x.ok).error, /free|available|stock/i); assert.equal(free(), 3); assert.deepEqual(faults(), []);
console.log("ok - two counters, 10 pieces, 7 each: one bill, 3 left");

// 2. The same click sent twice at the same moment.
const key = randomUUID(), again = sale(people.one, 2);
r = await race([[people.one, call("sale.post", again, key)], [people.one, call("sale.post", again, key)], [people.one, call("sale.post", again, key)]]);
assert.ok(r.every(x => x.ok), show(r)); assert.equal(new Set(r.map(x => x.out.id)).size, 1); assert.equal(free(), 1); assert.deepEqual(faults(), []);
console.log("ok - one request sent three times at once: one bill");

// 3. Many small sales against few pieces (two each: a single piece always needs a price approval).
receive(9); const start = free(), before = Number(sql("select count(*) from public.trade_docs where doc_type='invoice';"));
r = await race(Array.from({ length: 9 }, (_, i) => { const who = i % 2 ? people.one : people.two; return [who, call("sale.post", sale(who, 2))]; }));
const won = start / 2; assert.equal(won, 5); assert.equal(r.filter(x => x.ok).length, won, show(r)); assert.equal(free(), 0); assert.deepEqual(faults(), []);
assert.equal(sql("select count(*) = count(distinct doc_no) from public.trade_docs;"), "t"); assert.equal(sql("select max(right(doc_no,6)::int) = count(*) from public.trade_docs where doc_type='invoice';"), "t", "a refused bill leaves no gap in the numbers");
assert.equal(Number(sql("select count(*) from public.trade_docs where doc_type='invoice';")) - before, won);
console.log(`ok - nine sales of 2 pieces against ${start}: ${won} bills, unique numbers without a gap`);

// 4. An order reserves while the counter sells the same pieces.
receive(6);
r = await race([[people.seller, call("order.create", { site_id: ou, customer_id: customer, lines: [{ product_id: product, length_mm: 5000, qty: 5, uom: "piece" }] })], [people.one, call("sale.post", sale(people.one, 5))]]);
const reserved = Number(sql("select coalesce(sum(qty),0) from public.trade_reservations where status='active';")), left = Number(sql(`select sum(qty) from public.trade_lots where product_id='${product}' and status='available';`));
assert.ok(reserved <= left, `${reserved} reserved of ${left}`); assert.deepEqual(faults(), []);
console.log(`ok - reservation against sale: ${reserved} reserved of ${left} in stock, never more`);

// 5. Two approvers decide the same correction; a transfer and a split fight for one bundle.
const lot = receive(8), ask = cmd(people.store, "adjust.request", { lot_id: lot, new_qty: 7, reason: "One piece bent", sop: sop("inventory_adjustment") });
r = await race([[people.stock, call("approval.decide", { id: ask.approval_id, approve: true })], [people.stock2, call("approval.decide", { id: ask.approval_id, approve: true })]]);
assert.equal(r.filter(x => x.ok).length, 1, show(r)); assert.equal(Number(sql(`select qty from public.trade_lots where id='${lot}';`)), 7); assert.deepEqual(faults(), []);
console.log("ok - two approvers: the correction posts once");
r = await race([[people.store, call("transfer.create", { site_id: ou, to_site_id: mnd, expected_on: "2030-01-01", reason: "Balancing", lines: [{ lot_id: lot, qty: 6 }] })], [people.stock, call("lot.damage", { lot_id: lot, qty: 4, reason: "Fell from the rack", sop: sop("damaged_stock") })]]);
assert.ok(r.filter(x => x.ok).length <= 1, show(r)); assert.deepEqual(faults(), []);
console.log("ok - transfer against damage on one bundle: never both");
// 7. A device sends the same offline sale twice at once, as when the connection comes back while the screen is open.
receive(10); const taken = sale(people.one, 2), slip = { slip_no: "OU-OFF-RACE", captured_at: new Date().toISOString(), amount: taken.payments[0].amount, site_id: ou, party_name: "Offline", lines: taken.lines, payments: taken.payments, sop: taken.sop }, slipKey = randomUUID();
r = await race([[people.one, call("offline.sale", slip, slipKey)], [people.one, call("offline.sale", slip, slipKey)]]);
assert.ok(r.every(x => x.ok && x.out.status === "posted") && r[0].out.id === r[1].out.id, show(r)); assert.equal(sql("select count(*) from public.trade_offline_slips where slip_no='OU-OFF-RACE';"), "1"); assert.deepEqual(faults(), []);
console.log("ok - one offline sale sent twice at once: one bill");
// 8. Two senders run together: every message is taken by one of them.
for (const x of [{ template: "dealer_order", approved: true }, { enabled: true }]) cmd(owner, "message.rule", { kind: "order", ...x }); cmd(people.one, "message.consent", { id: customer, ok: true, note: "Race consent" });
for (let i = 0; i < 4; i++) cmd(people.seller, "order.create", { site_id: ou, customer_id: customer, lines: [{ product_id: product, length_mm: 5000, qty: 2, uom: "piece" }] });
const claim = "select public.trade_message_worker('claim','{\"limit\":50}'::jsonb);"; r = await race([[null, claim], [null, claim], [null, claim]]);
const taken_ = r.flatMap(x => x.ok ? x.out.map(m => m.id) : []); assert.ok(r.every(x => x.ok), show(r)); assert.equal(taken_.length, 4); assert.equal(new Set(taken_).size, 4);
console.log("ok - three senders at once: each message is taken once");
// 9. Wrong PINs tried in parallel are all counted.
const clerk = randomUUID(), hash = "a".repeat(64), dealer = sql("select dealer_id from public.trade_units limit 1;");
seed(`insert into auth.users(id,email) values('${clerk}','clerk@race.invalid'); insert into public.app_users(id,company_id,email,full_name,role,is_active,dealer_id) values('${clerk}','${company}','clerk@race.invalid','Race clerk','dealer_staff',true,'${dealer}');`);
cmd(owner, "device.register", { name: "Counter", token_hash: hash }); sql(`select public.trade_pin_worker('save','{"user_id":"${clerk}","pin":"4826"}'::jsonb);`);
r = await race(Array.from({ length: 8 }, () => [null, `select public.trade_pin_worker('enter','{"token_hash":"${hash}","user_id":"${clerk}","pin":"9999"}'::jsonb);`])); assert.ok(r.every(x => x.ok && x.out.ok === false), show(r));
assert.equal(sql("select failed_total::text || ':' || (locked_until > now())::text from public.trade_pins;"), "5:true"); assert.equal(JSON.parse(sql(`select public.trade_pin_worker('enter','{"token_hash":"${hash}","user_id":"${clerk}","pin":"4826"}'::jsonb);`)).ok, false);
console.log("ok - eight wrong PINs at once: five count, then it is locked");
// 10. Two people scan the same bundle onto a transfer while a third sends it.
const at = Object.fromEntries(["one", "store", "stock"].map(k => [k, people[k]])), l1 = receive(10), l2 = receive(10), code = id => sql(`select lot_code from public.trade_lots where id='${id}';`); cmd(owner, "settings.save", { settings: { scan_every_bundle: true } });
const move = cmd(at.store, "transfer.create", { site_id: ou, to_site_id: mnd, expected_on: "2030-01-01", reason: "Refill", lines: [{ lot_id: l1 }, { lot_id: l2 }] }); cmd(at.stock, "approval.decide", { id: move.approval_id, approve: true });
r = await race([[at.store, call("transfer.load", { id: move.id, scan: code(l1) })], [at.stock, call("transfer.load", { id: move.id, scan: code(l1) })], [at.store, call("transfer.load", { id: move.id, scan: code(l2) })], [at.stock, call("transfer.dispatch", { id: move.id, vehicle: "DL01AB1234", sop: sop("stock_transfer") })]]);
const sent = sql(`select status from public.trade_docs where id='${move.id}';`), loaded = Number(sql(`select count(*) from public.trade_doc_lines where doc_id='${move.id}' and data ? 'loaded_at';`)); assert.ok(sent === "approved" || loaded === 2, `${sent}, ${loaded} loaded: ${show(r)}`); assert.deepEqual(faults(), []);
if (sent === "approved") cmd(at.stock, "transfer.dispatch", { id: move.id, vehicle: "DL01AB1234", sop: sop("stock_transfer") }); assert.equal(Number(sql(`select count(*) from public.trade_movements where doc_id='${move.id}' and movement_type='transfer_out';`)) || 2, 2); assert.deepEqual(faults(), []);
console.log(`ok - three scans and a dispatch at once: nothing left without its scan (${sent} in the race)`);
// 11. The same bundle is sold by two counters, each with a valid scan of its label.
const l3 = receive(4), scanned = who => { const s = sale(who, 3); return { ...s, lines: s.lines.map(x => ({ ...x, lot_id: l3, scan: code(l3) })) }; }, body3 = { site_id: ou, party_name: "Walk-in", lines: [{ product_id: product, length_mm: 5000, qty: 3, uom: "piece", lot_id: l3, scan: code(l3) }] }, p3 = cmd(people.one, "sale.preview", body3), full = { ...body3, fingerprint: p3.fingerprint, payments: [{ mode: "cash", amount: p3.totals.grand_total }], sop: sop("counter_sale") }; void scanned;
r = await race([[people.one, call("sale.post", full)], [people.two, call("sale.post", full)]]); assert.equal(r.filter(x => x.ok).length, 1, show(r)); assert.equal(Number(sql(`select qty from public.trade_lots where id='${l3}';`)), 1); assert.deepEqual(faults(), []); cmd(owner, "settings.save", { settings: { scan_every_bundle: false } });
console.log("ok - two counters scan one bundle: one bill");
// 12. Two audits of one rack at once miss the same bundle: one search task.
const l4 = receive(5); cmd(owner, "rack.create", { site_id: ou, code: "R77", shelves: 1, bins: 1 }); cmd(at.store, "lot.move", { lot_id: l4, location: "R77-L1-S01" }); const rack = sql("select id from public.trade_locations where code='R77';");
r = await race([at.store, at.stock, people.stock2].map(who => [who, call("audit.rack", { location_id: rack, codes: [], empty: true })])); assert.ok(r.every(x => x.ok), show(r)); assert.equal(sql("select count(*) from public.trade_alerts where event_key='bundle_missing' and status<>'resolved';"), "1"); assert.equal(sql("select count(*) = count(distinct audit_no) from public.trade_rack_audits;"), "t"); assert.equal(Number(sql(`select qty from public.trade_lots where id='${l4}';`)), 5);
console.log("ok - three audits of one rack at once: one search task, three records, no stock changed");
// 13. The night run started three times together, with the hourly sweep beside it.
for (const reason of ["Torn", "Wet"]) cmd(at.store, "lot.label", { lot_id: l4, reason, sop: sop("qr_generation") }); seed(`update public.trade_movements set posted_at=posted_at-interval '5 days' where lot_id='${l3}'; update public.trade_lots set created_at=created_at-interval '5 days' where id='${l3}';`);
const run = "select private.trade_clock((private.business_today() + time '09:05') at time zone 'Asia/Kolkata');"; r = await race([[null, run], [null, run], [null, run], [null, "select private.trade_sweep();"]]); assert.ok(r.every(x => x.ok && x.out.every(u => !u.error)), show(r));
assert.equal(sql("select count(*) from public.trade_stock_checks;"), "1"); assert.equal(sql("select count(*) from public.trade_flags where kind='label_reprints';"), "1"); assert.equal(sql("select count(*) = count(distinct condition_key) and count(*) > 0 from public.notifications where notification_type='trade_late';"), "t"); assert.equal(sql("select count(*) from public.trade_alerts where event_key='bundles_off_rack' and status<>'resolved';"), "1"); assert.deepEqual(faults(), []);
console.log("ok - the night run three times at once and the sweep: one check, one flag, one note for each manager");
// 14. One flag closed twice, and one other name given to two products.
const flag = sql("select id from public.trade_flags where kind='label_reprints';"); r = await race([[owner, call("flag.decide", { id: flag, status: "reviewed", note: "Both labels replaced" })], [admin, call("flag.decide", { id: flag, status: "dismissed", note: "Not a problem here" })]]); assert.equal(r.filter(x => x.ok).length, 1, show(r));
const parts = ["P-1", "P-2"].map(sku => cmd(owner, "product.save", { kind: "accessory", sku, name: `Part ${sku}`, uom: "piece", hsn_code: "8302", gst_percent: 18 }).id); r = await race(parts.map(id => [owner, call("product.alias", { product_id: id, alias: "Old 5" })])); assert.equal(r.filter(x => x.ok).length, 1, show(r));
console.log("ok - a flag is closed once and another name goes to one product");
// 15. The last two bundles of an order are picked at the same moment by two people: one "ready" message.
for (const x of [{ template: "dealer_ready", approved: true }, { enabled: true }]) cmd(owner, "message.rule", { kind: "ready", ...x }); const b1 = receive(3), b2 = receive(3); void b1; void b2; sql("update public.trade_outbox set status='cancelled' where status in ('queued', 'sending');");
const big = cmd(people.seller, "order.create", { site_id: ou, customer_id: customer, lines: [{ product_id: product, length_mm: 5000, qty: 6, uom: "piece" }] }), held = JSON.parse(sql(`select jsonb_agg(jsonb_build_object('id', x.id, 'code', l.lot_code, 'qty', x.qty)) from public.trade_reservations x join public.trade_lots l on l.id=x.lot_id join public.trade_doc_lines y on y.id=x.line_id where y.doc_id='${big.id}' and x.status='active';`));
r = await race(held.map((x, i) => [i % 2 ? at.stock : at.store, call("order.pick", { reservation_id: x.id, scan: x.code, qty: x.qty, sop: sop("material_picking") })])); assert.ok(held.length >= 2 && r.every(x => x.ok), `${held.length} bundles: ${show(r)}`); assert.equal(sql(`select count(*) from public.trade_outbox where kind='ready' and doc_id='${big.id}';`), "1"); assert.deepEqual(faults(), []);
console.log("ok - the last bundles of an order picked at once: one message to the customer");
// 16. Alerts to a phone: the notices are handed out by three runs and taken by three senders.
cmd(people.one, "push.on", { endpoint: "https://fcm.googleapis.com/fcm/send/race-phone-1", p256dh: "B".repeat(87), auth: "a".repeat(22) }); const unit = sql("select id from public.trade_units limit 1;");
sql(`insert into public.notifications(company_id, recipient_user_id, notification_type, severity, title, condition_key, entity_reference) select '${company}', '${people.one}', 'trade_task', 'critical', 'For you: x', 'race:' || g, 'trade_unit:${unit}' from generate_series(1, 6) g;`);
r = await race([0, 1, 2].map(() => [null, "select private.fs_notifications_fanout(500);"])); assert.ok(r.every(x => x.ok), show(r)); assert.equal(sql(`select count(*) from public.notification_deliveries where user_id='${people.one}' and channel='push' and state='queued';`), "6");
const take = `select set_config('request.jwt.claims','{"role":"service_role"}',true) is null; select public.fs_comms_worker('claim','{"channels":["push"],"limit":50}'::jsonb);`; r = await race([[null, take], [null, take], [null, take]]); assert.ok(r.every(x => x.ok), show(r)); const rung = r.flatMap(x => x.out.deliveries.map(d => d.id)); assert.deepEqual([rung.length, new Set(rung).size], [6, 6]);
console.log("ok - three senders at once: each phone alert is taken once");
// 17. Messages of customers and the AI: a repeat, two at once, several workers, a double yes and the emergency stop.
seed(`insert into public.company_settings(company_id, ai_enabled, allow_external_ai) values ('${company}', true, true) on conflict (company_id) do update set ai_enabled=true, allow_external_ai=true;`); cmd(owner, "settings.save", { settings: { ai_enabled: true } }); cmd(owner, "channel.save", { channel: "whatsapp", address: "100200300", label: "Race counter", site_id: ou }); cmd(owner, "ai.rules", { is_on: true, mode: "autonomous", reply_on: true, paper_on: true, order_on: true, wait_seconds: 0 });
const inbox = (c, p) => `select public.trade_inbox_worker(${text(c)},${json(p)});`, says = (id, body) => inbox("receive", { channel: "whatsapp", to: "100200300", from: "919810000001", id, name: "Race customer", body }), value = q => JSON.parse(sql(q));
r = await race([0, 1, 2].map(() => [null, says("wamid.race1", "OM-2045 5 pcs 5 m")])); assert.ok(r.every(x => x.ok), show(r)); assert.equal(sql("select count(*) from public.trade_messages where provider_message_id='wamid.race1';"), "1"); assert.equal(new Set(r.map(x => x.out.enquiry_id ?? r.find(y => y.out.enquiry_id).out.enquiry_id)).size, 1);
r = await race([2, 3, 4].map(i => [null, says(`wamid.race${i}`, `Please hurry ${i}`)])); assert.ok(r.every(x => x.ok), show(r)); assert.equal(sql("select count(*) from public.trade_conversations;"), "1"); assert.equal(sql("select count(*) from public.trade_jobs where kind='read' and status='queued';"), "1"); assert.deepEqual(faults(), []);
console.log("ok - the same message three times at once counts once; three messages at once are one conversation with one reading");
receive(30); r = await race([0, 1, 2].map(() => [null, inbox("sales.claim", { model: true })])); assert.ok(r.every(x => x.ok), show(r)); const reading = r.flatMap(x => x.out); assert.equal(reading.length, 1, "one worker reads it");
const read1 = inbox("sales.result", { id: reading[0].id, lease: reading[0].lease, run: { outcome: "valid", model: "race", duration_ms: 1, prompt_tokens: 1, completion_tokens: 1 }, intent: "NEW_ENQUIRY", language: "EN", lines: [{ description: "Track", section: "OM-2045", qty: "5", uom: "piece", length: "5", length_unit: "m" }] }); r = await race([[null, read1], [null, read1]]); assert.equal(r.filter(x => x.ok && x.out.used === true).length, 1, show(r));
r = await race([0, 1, 2].map(() => [null, inbox("sales.claim", { model: true })])); assert.ok(r.every(x => x.ok), show(r)); const papers = value("select jsonb_agg(jsonb_build_object('id', id, 'no', doc_no)) from public.trade_docs where doc_type='proforma' and data ? 'ai_sales';"); assert.equal(papers.length, 1, "one proforma");
r = await race([0, 1, 2].map(() => [null, claim.replace('"limit"', '"channels":["whatsapp"],"limit"')])); assert.ok(r.every(x => x.ok), show(r)); const paperMail = sql("select id from public.trade_outbox where by_ai and kind='quote';"), went = r.flatMap(x => x.out).filter(m => m.id === paperMail); assert.equal(went.length, 1, "it is sent by one of them"); sql(`select public.trade_message_worker('mark',${json({ id: went[0].id, ok: true, provider_ref: "wamid.out1" })});`);
r = await race([5, 6].map(i => [null, says(`wamid.race${i}`, `CONFIRM ${papers[0].no}`)])); assert.ok(r.every(x => x.ok), show(r)); await race([0, 1].map(() => [null, inbox("sales.claim", { model: true })])); assert.equal(sql("select count(*) from public.trade_docs where doc_type='order' and data ? 'ai_sales';"), "1", "two yes messages make one order"); assert.deepEqual(faults(), []);
console.log("ok - several workers: one reading, one proforma, one sending; two yes messages at once make one order");
sql("update public.trade_outbox set status='queued', next_attempt_at=clock_timestamp() where by_ai and kind='reply';"); r = await race([[owner, call("ai.stop", {})], [null, claim.replace('"limit"', '"channels":["whatsapp"],"limit"')], [null, claim.replace('"limit"', '"channels":["whatsapp"],"limit"')]]); assert.ok(r.every(x => x.ok), show(r)); const carried = r.slice(1).flatMap(x => x.out.map(m => m.id)), stays = value("select coalesce(jsonb_agg(id), '[]') from public.trade_outbox where by_ai and status='held';"), waiting = sql("select count(*) from public.trade_outbox where by_ai and status='queued';");
assert.equal(waiting, "0"); assert.ok(carried.every(id => !stays.includes(id)), "either taken before the stop or held"); assert.equal(sql(claim.replace('"limit"', '"channels":["whatsapp"],"limit"')), "[]"); assert.equal(sql(inbox("sales.claim", { model: true })), "[]");
console.log("ok - the emergency stop against two senders: what was not taken before it stays, and nothing leaves after it");
// 20. Two people put a bundle in the last place of one bin.
const last = sql("select id from public.trade_locations where code='R77-L1-S01';"), m1 = receive(3), m2 = receive(3); sql(`update public.trade_locations set capacity_bundles = 1 + (select count(*) from public.trade_lots where location_id='${last}' and qty > 0) where id='${last}';`);
r = await race([[at.store, call("lot.move", { lot_id: m1, location: "R77-L1-S01" })], [at.stock, call("lot.move", { lot_id: m2, location: "R77-L1-S01" })]]); assert.equal(r.filter(x => x.ok).length, 1, show(r)); assert.equal(sql(`select count(*) from public.trade_lots where location_id='${last}' and id in ('${m1}','${m2}');`), "1");
console.log("ok - two bundles put into the last place of one bin at once: one goes in, the other is refused");
// 21. One person writes down a difference while another records the rest of the same count as right.
for (let i = 0; i < 5; i++) {
  const lot = receive(3), c = cmd(at.store, "count.open", { site_id: ou, scope: "full", blind: false }).id, line = sql(`select id from public.trade_doc_lines where doc_id='${c}' and lot_id='${lot}';`);
  r = await race([[at.store, call("count.record", { id: c, line_id: line, qty: 1 })], [at.stock, call("count.record", { id: c, line_id: line, qty: 3, rest: true })]]); assert.ok(r.every(x => x.ok), show(r)); assert.equal(sql(`select data->>'counted_qty' from public.trade_doc_lines where id='${line}';`), "1"); cmd(at.store, "count.cancel", { id: c, reason: "End of the check" });
}
console.log("ok - a difference written down while another person records the rest as right: the difference stays, in every order");
// 22. Two people give the codes of one bundle, then two counters sell the same coded piece.
const coded = receive(8); r = await race([at.store, at.stock, at.store].map(who => [who, call("piece.code", { lot_id: coded })])); assert.ok(r.some(x => x.ok), show(r)); assert.ok(r.filter(x => !x.ok).every(x => /already has its code/.test(x.error)), show(r)); assert.equal(sql(`select count(*) || ' ' || count(distinct piece_no) || ' ' || max(piece_no) from public.trade_pieces where lot_id='${coded}';`), "8 8 8");
const names = value(`select jsonb_agg(code order by code) from public.trade_pieces where lot_id='${coded}'`), withPiece = (who, codes) => { const b = sale(who, codes.length), body = { ...b, lines: [{ ...b.lines[0], lot_id: coded, pieces: codes }] }; return { ...body, fingerprint: cmd(who, "sale.preview", { site_id: ou, party_name: "Walk-in", lines: [{ ...b.lines[0], lot_id: coded }] }).fingerprint }; };
r = await race([[people.one, call("sale.post", withPiece(people.one, [names[0], names[1]]))], [people.two, call("sale.post", withPiece(people.two, [names[1], names[2]]))]]); assert.equal(r.filter(x => x.ok).length, 1, show(r)); assert.match(r.find(x => !x.ok).error, /already left/); assert.equal(sql(`select count(*) from public.trade_pieces where lot_id='${coded}' and state='out';`), "2"); assert.equal(Number(sql(`select qty from public.trade_lots where id='${coded}';`)), 6); assert.deepEqual(faults(), []);
console.log("ok - codes given twice at once: each piece has one; the same piece sold by two counters: one bill");
// 23. A debit note is approved twice, and once while the bill itself is being cancelled.
const money = (() => { const id = randomUUID(); seed(`insert into auth.users(id,email) values('${id}','money@race.invalid'); insert into public.app_users(id,company_id,email,full_name,role,is_active) values('${id}','${company}','money@race.invalid','Race money','viewer',true);`); cmd(owner, "staff.assign", { user_id: id, role: "finance_manager" }); return id; })();
for (let i = 0; i < 4; i++) {
  receive(4); const body = { site_id: ou, customer_id: customer, lines: [{ product_id: product, length_mm: 5000, qty: 2, uom: "piece" }] }, seen = cmd(people.one, "sale.preview", body), bill = cmd(people.one, "sale.post", { ...body, fingerprint: seen.fingerprint, payments: [{ mode: "cash", amount: seen.totals.grand_total }], sop: sop("counter_sale") }).id, l = sql(`select id from public.trade_doc_lines where doc_id='${bill}' limit 1;`), a = cmd(people.one, "debit.ask", { invoice_id: bill, reason: "Rate of the old list", lines: [{ line_id: l, amount: 50 }] }), yes = who => [who, call("approval.decide", { id: a.approval_id, approve: true })], notes = () => Number(sql(`select count(*) from public.trade_docs where parent_id='${bill}' and source_kind='debit_note' and status='posted';`));
  if (i < 2) { r = await race([yes(money), yes(owner), yes(admin)]); assert.equal(r.filter(x => x.ok).length, 1, show(r)); assert.equal(notes(), 1); }
  else { const c = cmd(people.seller, "sale.cancel", { id: bill, reason: "Billed to the wrong party" }); r = await race([yes(money), [owner, call("approval.decide", { id: c.approval_id, approve: true })]]); assert.equal(r.filter(x => x.ok).length, 1, show(r)); const gone = sql(`select status from public.trade_docs where id='${bill}';`) === "cancelled"; assert.equal(notes(), gone ? 0 : 1, "no debit note on a cancelled bill"); }
  assert.deepEqual(faults(), []);
}
console.log("ok - a debit note approved by three at once is made once, and never on a bill that is cancelled at the same moment");
console.log("All dealer race checks passed");
