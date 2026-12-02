import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { createCustomerServiceFixture, fixtureTwo, serviceIds as i } from "../scripts/lib/customer-service-fixture.mjs";

test("customer, dealer, compliance, API and export workflows use the same replayed records", { timeout: 180_000 }, async t => {
  const f = await createCustomerServiceFixture().catch(error => {
    throw new Error(`Fixture setup: ${error.message} [${error.code ?? "migration"}]`, { cause: error });
  });
  t.after(() => f.close());
  const portal = (actor, command, input = {}) => f.rpc(actor, "fs_customer_service", command, input);
  const desk = (actor, command, input = {}) => f.rpc(actor, "fs_service_staff_orders", command, { order_id: i.order, ...input });
  const dealer = (actor, command, input = {}) => f.rpc(actor, "fs_dealer_service", command, input);
  const vault = (actor, command, input = {}) => f.rpc(actor, "fs_compliance_vault", command, input);
  const integrations = (actor, command, input = {}) => f.rpc(actor, "fs_customer_integration_admin", command, { customer: i.customer, ...input });
  const commercial = (actor, kind, command, input = {}) => f.rpc(actor, "fs_commercial_register", kind, command, input);
  const request = (hash, resource, order = null, document = null) => f.rpc("service_role", "fs_customer_api_request", hash, resource, order, document, 1);
  const worker = (command, delivery = null, lease = null, result = null) =>
    f.rpc("service_role", "fs_customer_webhook_worker", command, delivery, lease, result);
  const reject = (fn, code) => assert.rejects(fn, error => error.code === code);

  await t.test("FS-23 reconciles owned stock, filters the dealer catalogue, and prices a retried order once", async () => {
    const home = await dealer(i.dealerAdmin, "home");
    assert.equal(home.slab, "Trade Gold");
    assert.equal(home.scheme.turnover, 118000);
    assert.equal(home.scheme.earned_percent, 0);
    const profile = home.catalog.find(p => p.profile_id === i.profile);
    assert.deepEqual([profile.factory_kg, profile.held_kg, profile.rate], [820, 130, 288]);
    const other = await dealer(i.secondDealer, "home");
    assert.equal(other.catalog.length, 1);
    assert.deepEqual([other.catalog[0].held_kg, other.catalog[0].rate], [950, 318]);
    await dealer(i.dealerAdmin, "favourite", { profile: i.profile, saved: true });
    assert.deepEqual((await dealer(i.dealerAdmin, "home", { favourites_only: true })).catalog.map(p => p.profile_id), [i.profile]);
    assert.equal((await dealer(i.dealerStaff, "home", { favourites_only: true })).catalog.length, 0);
    assert.equal((await dealer(i.dealerStaff, "home")).scheme.turnover, null);
    const input = { id: i.dealerRequest, items: [{ profile: i.profile, kg: 120 }] };
    await reject(dealer(i.secondDealer, "order", { ...input, items: [{ profile: i.profileTwo, kg: 1 }] }), "22023");
    await reject(dealer(i.dealerAdmin, "order", { ...input, items: [{ profile: i.profile, kg: 821 }] }), "22023");
    const first = await dealer(i.dealerAdmin, "order", input);
    const retry = await dealer(i.dealerAdmin, "order", input);
    assert.equal(first.id, retry.id);
    assert.deepEqual(first.pricing, retry.pricing);
    assert.equal(first.pricing.quantity_discount, 1.5);
    assert.equal(first.pricing.estimated_subtotal, 34041.6);
    assert.equal((await f.result("select count(*)::int n from dealer_orders where id=$1", [first.id])).n, 1);
    await reject(dealer(i.dealerStaff, "invoice", { id: i.invoice }), "42501");
    await reject(dealer(i.secondDealer, "invoice", { id: i.invoice }), "P0002");
    assert.equal((await dealer(i.dealerAdmin, "statement.export")).rows[0].invoice_number, "INV-260782");
    const directory = await f.db.transaction(async tx => {
      await tx.exec("set local role authenticated");
      await tx.query("select set_config('request.jwt.claim.sub',$1,true)", [i.dealerAdmin]);
      return (await tx.query("select id from app_users order by id")).rows.map(row => row.id);
    });
    assert.deepEqual(directory, [i.dealerAdmin, i.dealerStaff]);
  });

  await t.test("FS-32 keeps versions and each renewal threshold scoped to the accountable owner", async () => {
    assert.equal((await vault(i.quality, "list")).rows[0].version, 1);
    assert.equal((await vault(i.outsider, "list")).rows.length, 0);
    await reject(vault(i.outsider, "download", { id: i.obligation, version: 1 }), "P0002");
    await reject(vault(i.dealerAdmin, "list"), "42501");
    for (const shift of [-30, 0, 23, 30]) {
      const send = () => f.result("select private.fs_compliance_send_reminders($1,$2::date+$3::int) count", [i.company, f.today, shift]);
      assert.equal((await send()).count, 1);
      assert.equal((await send()).count, 0);
    }
    assert.deepEqual((await f.q("select days from private.fs_compliance_reminders order by days desc")).rows.map(row => row.days), [60,30,7,0]);
    const target = await f.result("select distinct recipient_user_id from notifications where notification_type='compliance_renewal'");
    assert.equal(target.recipient_user_id, i.quality);
    const next = await f.result("select ($1::date+365)::text expiry", [f.today]);
    await vault(i.quality, "save", { ...f.compliance, reference: "WB-2027-014", expires_on: next.expiry, version: 1, path: f.paths.renewal });
    assert.deepEqual((await vault(i.quality, "history", { id: i.obligation })).map(r => r.version), [2,1]);
    assert.equal((await vault(i.quality, "download", { id: i.obligation, version: 1 })).path, f.paths.compliance);
    await reject(vault(i.quality, "save", { ...f.compliance, version: 1 }), "22023");
  });

  await t.test("FS-69 isolates the customer projection, history, payments, revised approvals and complaint evidence", async () => {
    const tracked = await portal(i.buyer, "track", { order_id: i.order });
    assert.deepEqual(tracked.shipments.map(d => d.dispatch_number), ["DS-260192"]);
    assert.equal(tracked.milestones.at(-1).stage, "dispatched");
    assert.deepEqual(tracked.documents.map(d => d.kind), ["file", "invoice", "packing"]);
    assert.doesNotMatch(JSON.stringify(tracked), /INTERNAL-|driver_phone|margin|supplier_rate/);
    await reject(portal(i.secondBuyer, "track", { order_id: i.order }), "P0002");
    await reject(portal(i.buyer, "track", { order_id: i.orderOther }), "P0002");
    await reject(portal(i.secondBuyer, "invoice", { id: i.invoice }), "P0002");
    await reject(portal(i.viewer, "decide", { order_id: i.order, id: f.drawing, decision: "approved" }), "42501");
    const stalePath = f.scope("publication", i.order, fixtureTwo.order);
    await f.upload(stalePath);
    const latest = await desk(i.owner, "file.publish", { kind: "drawing", label: "Frame drawing revision 2", path: stalePath });
    await reject(portal(i.buyer, "decide", { order_id: i.order, id: f.drawing, decision: "approved" }), "22023");
    await portal(i.buyer, "decide", { order_id: i.order, id: latest.id, decision: "approved" });
    const reviewed = await desk(i.owner, "detail");
    assert.equal(reviewed.files.find(file => file.id === latest.id).decision_by, "Asha Sharma");
    const order = await portal(i.buyer, "reorder", { id: i.reorder, order_id: i.order, text: "Repeat the previous frame profile" });
    assert.equal(order.id, i.reorder);
    assert.deepEqual((await desk(i.owner, "detail")).reorders[0].reorder_lines.map(line => [line.profile_code, line.kg]), [["OM-450", 400]]);
    await desk(i.owner, "reorder.review", { id: order.id, kind: "under_review" });
    await reject(portal(i.secondBuyer, "complaint", { id: i.complaint, order_id: i.orderSecond,
      text: "Surface damage on half the lot", photos: [f.paths.photo] }), "22023");
    const ncr = await portal(i.buyer, "complaint", { id: i.complaint, order_id: i.order, text: "Surface damage on half the lot", photos: [f.paths.photo] });
    assert.match(ncr.reference, /^NCR-/);
    assert.equal((await desk(i.quality, "photo", { id: i.complaint, index: 1 })).path, f.paths.photo);
    await reject(desk(i.outsider, "photo", { id: i.complaint, index: 1 }), "P0002");
    await desk(i.quality, "ncr.close", { id: i.complaint, label: "Verified corrective packing and agreed resolution" });
    assert.equal((await desk(i.quality, "detail")).ncrs[0].closure_note, "Verified corrective packing and agreed resolution");
    assert.equal((await portal(i.buyer, "statement")).outstanding, 93000);
    assert.deepEqual((await portal(i.buyer, "statement.export", { from: "2000-01-01", to: "2000-01-02" })).rows, []);
    assert.match((await portal(i.buyer, "pay", { id: i.invoice })).url, /^https:\/\/checkout/);
    await f.q("update private.fs_service_payment_links set expires_at=now()-interval '1 day' where invoice_id=$1", [i.invoice]);
    await reject(portal(i.buyer, "pay", { id: i.invoice }), "P0002");
  });

  await t.test("FS-85 authenticates, scopes and limits requests and leases customer-specific events", async () => {
    const hash = createHash("sha256").update("synthetic-secret").digest("hex");
    const expiry = (await f.result("select (now()+interval '8 days')::text value")).value;
    const key = await integrations(i.owner, "key.create", { prefix: "eos_cust_abcdef", label: "Warehouse", limit: 60, expires_at: expiry, hash });
    await reject(f.rpc(i.buyer, "fs_customer_api_request", hash, "orders", null, null, 1), "42501");
    assert.equal((await request("missing", "orders")).status, 401);
    assert.deepEqual((await request(hash, "orders")).data.items.map(item => item.order_number), ["SO-260348"]);
    assert.equal((await request(hash, "order", i.orderSecond)).status, 404);
    assert.equal((await request(hash, "invoice", i.order, i.invoiceSecond)).status, 404);
    assert.deepEqual((await request(hash, "dispatches")).data.items.map(item => item.dispatch_number), ["DS-260192"]);
    const doc = await request(hash, "file", i.order, f.certificate);
    assert.equal(doc.status, 200);
    assert.equal(doc.data.path, f.paths.certificate);
    await f.q("update private.fs_customer_api_keys set window_start=date_trunc('minute',now()),window_used=600 where id=$1", [key.id]);
    assert.equal((await request(hash, "orders")).status, 429);
    const history = await integrations(i.owner, "list");
    assert.doesNotMatch(JSON.stringify(history), new RegExp(hash));
    assert.ok(history.access.some(row => row.status === 404));
    await integrations(i.owner, "key.revoke", { id: key.id });
    assert.equal((await request(hash, "orders")).status, 401);
    const sub = await integrations(i.owner, "webhook.subscribe", { destination: "warehouse", events: ["invoice.issued","dispatch.released"] });
    await f.issueInvoice("API-ISSUED");
    const [claimed] = await worker("claim");
    assert.equal(claimed.subscription, sub.id);
    assert.equal(claimed.event, "invoice.issued");
    assert.doesNotMatch(JSON.stringify(claimed.data), /subtotal|supplier|INTERNAL-/);
    assert.deepEqual(await worker("claim"), []);
    assert.equal((await worker("finish", claimed.id, fixtureTwo.dispatch, "delivered")).confirmed, false);
    assert.equal((await worker("finish", claimed.id, claimed.lease, "network_error")).confirmed, true);
    assert.deepEqual(await worker("claim"), []);
    await f.q("update private.fs_customer_webhook_deliveries set next_attempt=now()-interval '1 minute' where id=$1", [claimed.id]);
    const [retried] = await worker("claim");
    assert.equal(retried.id, claimed.id);
    assert.notEqual(retried.lease, claimed.lease);
    await worker("finish", retried.id, retried.lease, "delivered");
    const delivery = (await integrations(i.owner, "list")).deliveries[0];
    assert.deepEqual([delivery.status, delivery.attempts], ["delivered", 2]);
  });

  await t.test("FS-128 connects reciprocal quotation and order links, verifies a file and observes opt-out", async () => {
    await reject(commercial(i.owner, "tender", "link", { id: i.tender, order: i.order, quote: i.quoteSecond }), "23514");
    await commercial(i.owner, "tender", "link", { id: i.tender, order: i.order });
    const { rows: tenders } = await commercial(i.owner, "tender", "list", { quote: i.quote, order: i.order });
    assert.deepEqual(tenders.map(row => row.id), [i.tender]);
    assert.equal(tenders[0].quote_number, "QT-260184");
    await reject(commercial(i.owner, "export", "save", { ...f.exportInput, order: i.orderOther }), "P0002");
    await reject(commercial(i.owner, "export", "save", { ...f.exportInput, order: i.orderSecond, status: "shipped" }), "22023");
    const saved = await commercial(i.owner, "export", "save", f.exportInput);
    const path = f.scope("export", saved.id, i.exportPdf);
    await f.upload(path);
    await commercial(i.owner, "export", "file.record", { id: saved.id, path, document: "packing_list" });
    await commercial(i.owner, "export", "file.record", { id: saved.id, path, document: "packing_list" });
    const record = (await commercial(i.owner, "export", "list", { quote: i.quote, order: i.order })).rows[0];
    assert.equal(record.documents.length, 1);
    assert.deepEqual([record.quote_number, record.order_number], ["QT-260184","SO-260348"]);
    const { id: file } = record.documents[0];
    await commercial(i.owner, "export", "file.verify", { id: saved.id, file });
    assert.equal((await commercial(i.owner, "export", "file.download", { id: saved.id, file })).path, path);
    await reject(commercial(i.dealerAdmin, "export", "list"), "42501");
    await f.q("insert into feature_flags(company_id,module_name,is_enabled) values($1,'export_docs',false) on conflict(company_id,module_name) do update set is_enabled=false", [i.company]);
    await reject(commercial(i.owner, "export", "list"), "42501");
  });
});
