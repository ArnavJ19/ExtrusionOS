import assert from "node:assert/strict";
import test from "node:test";
import { createNov5Fixture, nids as ids } from "../scripts/lib/nov-batch5-fixture.mjs";

const note = "Synthetic receipt checked against the supplier heat and weights";
let f;
test.before(async () => { f = await createNov5Fixture(); });
test.after(async () => { await f?.close(); });
test.beforeEach(async () => { await f.start(); });
test.afterEach(async () => { await f.rollback(); });

async function accept(quantity, certificate_ref) {
  const saved = await f.apply({ action: "incoming.dispose", receipt_line_id: ids.receiptLine, disposition: "accept",
    quantity, certificate_ref, evidence: "Reviewed synthetic supplier certificate", note }, ids.quality);
  assert.equal(saved.state, "confirmed", JSON.stringify(saved));
  const [result] = await f.asSystem("select id from incoming_dispositions where receipt_line_id=$1 and certificate_ref=$2", [ids.receiptLine, certificate_ref]);
  return result.id;
}

function release(receipt_acceptance_id, overrides = {}) {
  return { action: "incoming.release_physical", receipt_line_id: ids.receiptLine, receipt_acceptance_id,
    receipt_lot_label: "FS7-MEASURED", heat_number: "FS7-SUPPLIER-HEAT", alloy: "6063", temper: "T6", diameter_inch: 7,
    diameter_mm: 178, length_mm: 1000, billet_weights_kg: [34.002, 46.001], note, ...overrides };
}

test("Certified partial receipt posts exactly the weighed pieces and joins both directions of trace", async () => {
  const decision = await accept(80.003, "FS7-MTC");
  const otherDecision = await accept(100, "FS7-MTC-OTHER");
  const command = release(decision);
  const preview = await f.prepare(command, ids.inventory);
  assert.equal(preview.state, "prepared");
  assert.equal(preview.review.facts.Quantity, "80.003 kg");
  assert.equal(preview.review.facts["Mill test certificate"], "FS7-MTC");
  assert.equal(preview.review.facts.Supplier, "Billet Metals");
  assert.equal(preview.review.facts.Receipt, "GRN-1");
  assert.equal(preview.review.facts["Receipt lot label"], "FS7-MEASURED");
  assert.deepEqual(await f.asSystem("select id from outsourced_billet_batches where id=$1", [preview.request_id]), []);

  const saved = await f.commit(preview, ids.inventory);
  assert.equal(saved.state, "confirmed", JSON.stringify(saved));
  assert.deepEqual(await f.commit(preview, ids.inventory), saved);
  const lotId = preview.request_id;
  const [lot] = await f.asSystem(`select lot.id,lot.batch_number,lot.receipt_lot_label,lot.vendor_id,lot.supplier_heat_number,lot.weight_kg::text weight_kg,
      lot.received_date=receipt.receipt_date date_matches,lot.inventory_item_id,lot.expense_ledger_id
    from outsourced_billet_batches lot cross join purchase_receipts receipt where lot.id=$1 and receipt.id=$2`, [lotId, ids.receipt]);
  assert.match(lot.batch_number, /^OBB-\d{4}-\d{4,}$/);
  assert.deepEqual(lot, { id: lotId, batch_number: lot.batch_number, receipt_lot_label: "FS7-MEASURED",
    vendor_id: ids.vendor, supplier_heat_number: "FS7-SUPPLIER-HEAT", weight_kg: "80.003",
    date_matches: true, inventory_item_id: null, expense_ledger_id: null });
  const [released] = await f.asSystem(`select billet_batch_id,canonical_outsourced_batch_id,receipt_acceptance_id,released_by,quantity_kg::text quantity
    from incoming_stock_releases where receipt_line_id=$1`, [ids.receiptLine]);
  assert.deepEqual(released, { billet_batch_id: null, canonical_outsourced_batch_id: lotId, receipt_acceptance_id: decision,
    released_by: ids.inventory, quantity: "80.003" });
  assert.deepEqual(await f.asSystem("select id from billet_batches"), []);
  const weights = await f.asSystem(`select b.billet_number,b.weight_kg::text nominal,b.measured_weight_kg::text measured,
      e.quantity_kg::text receipt,m.quantity::text ledger,e.actor_id
    from foundry_billets b join billet_stock_events e on (e.company_id,e.foundry_billet_id)=(b.company_id,b.id)
    join stock_movements m on (m.company_id,m.source_billet_event_id)=(e.company_id,e.id)
    where b.outsourced_batch_id=$1 and e.movement_type='receipt' order by b.billet_number`, [lotId]);
  assert.deepEqual(weights, [
    { billet_number: 1, nominal: "34.002", measured: "34.002", receipt: "34.002", ledger: "34.002", actor_id: ids.inventory },
    { billet_number: 2, nominal: "46.001", measured: "46.001", receipt: "46.001", ledger: "46.001", actor_id: ids.inventory }
  ]);
  assert.deepEqual(await f.asSystem("select id from stock_movements where source_type='outsourced_billet_batches' and source_id=$1", [lotId]), []);
  assert.deepEqual(await f.asSystem("select id from expense_ledger where source_module='foundry' and source_record_id=$1", [lotId]), []);
  const [audit] = await f.asSystem("select actor_id,facts from assurance_events where action='incoming.release_physical' and entity_id=$1", [ids.receiptLine]);
  assert.equal(audit.actor_id, ids.inventory);
  assert.equal(audit.facts["Purchased lot ID"], lotId);
  assert.equal(audit.facts["Quality decision ID"], decision);

  const detail = await f.command("detail", { view: "incoming", id: ids.receiptLine }, ids.owner);
  assert.equal(detail.row.details.releases.length, 1);
  assert.equal(detail.row.details.releases[0].physical_href, `/foundry/outsourced-billets/${lotId}`);
  assert.equal(detail.row.details.releases[0].certificate_ref, "FS7-MTC");
  assert.equal(detail.row.details.dispositions.find(item => item.id === decision).billet_releasable, 0);
  assert.equal(detail.row.details.dispositions.find(item => item.id === otherDecision).billet_releasable, 100);
  for (const [type, id, forward, linkedType, linked] of [
    ["receipt_line", ids.receiptLine, true, "outsourced_batch", lotId],
    ["outsourced_batch", lotId, false, "receipt_line", ids.receiptLine],
  ]) {
    assert.deepEqual(await f.asSystem("select node_type,node_id,kg::text kg from private.trace_step($1,$2,$3,$4)",
      [ids.company, type, id, forward]), [{ node_type: linkedType, node_id: linked, kg: "80.003" }]);
  }
  await assert.rejects(f.prepare({ action: "incoming.reverse", id: decision, note }, ids.quality), /physical billet lot depends on this certificate/);
  await assert.rejects(f.asSystem("update outsourced_billet_batches set weight_kg=200 where id=$1", [lotId]), /fixed after release/);
  await assert.rejects(f.asSystem("update foundry_billets set weight_kg=20 where outsourced_batch_id=$1", [lotId]), /original measurements are fixed/);
  const direct = await f.asUser("update foundry_billets set measured_weight_kg=20 where outsourced_batch_id=$1 returning id", [lotId], ids.owner)
    .catch(error => { assert.equal(error.code, "42501"); return []; });
  assert.deepEqual(direct, []);
});

test("Each heat certificate has its own release limit and stale or unauthorized requests record no stock", async () => {
  const decision = await accept(110, "FS7-MTC-A");
  const otherDecision = await accept(100, "FS7-MTC-B");
  const command = release(decision);
  for (const actor of [ids.quality, ids.productionManager, ids.viewer, ids.dealer]) {
    await assert.rejects(f.prepare(command, actor), { code: "42501" });
  }
  await assert.rejects(f.prepare(command, ids.foreign), /received purchase line is unavailable/);
  await assert.rejects(f.prepare(release(decision, { receipt_line_id: ids.receiptLineMetres }), ids.inventory), /measured in kg/);
  await assert.rejects(f.prepare(release(ids.receipt), ids.inventory), /current quality decision/);
  await assert.rejects(f.prepare(release(decision, { billet_weights_kg: [55.0001] }), ids.inventory), /at most 3 decimals/);
  await assert.rejects(f.prepare(release(decision, { billet_weights_kg: [111] }), ids.inventory), /Only 110 kg remains/);
  await f.seed("insert into company_settings(company_id,metal_receipt_max_kg,metal_receipt_weighbridge_threshold_kg) values($1,120,75)", [ids.company]);
  await assert.rejects(f.prepare(command, ids.inventory), /weighbridge slip reference/);

  const competing = await f.prepare(release(decision, { receipt_lot_label: "FS7-COMPETING", billet_weights_kg: [15] }), ids.inventory);
  const committed = await f.apply({ ...command, weighbridge_reference: "WB-SYNTHETIC" }, ids.inventory);
  assert.equal(committed.state, "confirmed", JSON.stringify(committed));
  const stale = await f.commit(competing, ids.inventory);
  assert.equal(stale.state, "rejected");
  assert.match(stale.result.message, /relevant source changed/i);
  assert.deepEqual(await f.asSystem("select id from outsourced_billet_batches where receipt_lot_label='FS7-COMPETING'"), []);
  await assert.rejects(f.prepare(release(decision, { receipt_lot_label: "FS7-CONFLICT", billet_weights_kg: [30] }), ids.inventory), /Only 29.997 kg remains/);
  const duplicate = release(otherDecision, { billet_weights_kg: [10] });
  await assert.rejects(f.prepare(duplicate, ids.inventory), /already exists/);
  const legacy = { action: "incoming.release", receipt_line_id: ids.receiptLine, quantity_kg: 10, batch_number: command.receipt_lot_label, alloy: "6063", temper: "T6", note };
  await assert.rejects(f.prepare(legacy, ids.inventory), /use Release measured billets/);
  assert.equal((await f.asSystem("select count(*)::int n from incoming_stock_releases"))[0].n, 1);
});

test("A legacy prepared release cannot create stock, and its confirmed receipt history still resolves", async () => {
  const mutation = { action: "incoming.release", receipt_line_id: ids.receiptLine, quantity_kg: 50,
    batch_number: "OLD-RECEIPT", alloy: "6063", temper: "T6", note };
  const legacyLot = f.nextId(), oldRequest = f.nextId(), pendingRequest = f.nextId();
  const fingerprint = "12345678901234567890123456789012";
  const result = { label: "Billet batch OLD-RECEIPT released", href: `/tasks/assurance/incoming/${ids.receiptLine}`, message: "Stock was released." };
  await accept(75, "HISTORIC-MTC");
  await f.seed(`insert into private.billet_batches(id,company_id,batch_number,alloy,temper,total_weight_kg,available_weight_kg,received_date,status)
    values($1,$2,'OLD-RECEIPT','6063','T6',50,50,current_date,'available')`, [legacyLot, ids.company]);
  await f.seed(`insert into incoming_stock_releases(company_id,receipt_line_id,billet_batch_id,quantity_kg,released_by)
    values($1,$2,$3,50,$4)`, [ids.company, ids.receiptLine, legacyLot, ids.inventory]);
  await f.seed(`insert into assurance_requests(request_id,company_id,actor_id,mutation,fingerprint,review,state,result)
    values($1,$3,$4,$5,$6,'{"title":"Historical release"}','confirmed',$7),
      ($2,$3,$4,$5,$6,'{"title":"Historical release"}','prepared',null)`,
    [oldRequest, pendingRequest, ids.company, ids.inventory, mutation, fingerprint, result]);

  assert.deepEqual((await f.commit({ request_id: oldRequest, fingerprint }, ids.inventory)).result, result);
  assert.equal((await f.command("outcome", { request_id: oldRequest }, ids.inventory)).state, "confirmed");
  await assert.rejects(f.command("outcome", { request_id: oldRequest }, ids.foreign), { code: "42501" });
  const pending = await f.commit({ request_id: pendingRequest, fingerprint }, ids.inventory);
  assert.equal(pending.state, "rejected");
  assert.match(pending.result.message, /use Release measured billets/);
  await assert.rejects(f.prepare({ ...mutation, batch_number: "NEW-OLD-RECEIPT" }, ids.inventory), /use Release measured billets/);
  const detail = await f.command("detail", { view: "incoming", id: ids.receiptLine }, ids.inventory);
  assert.equal(detail.row.details.releases[0].batch_number, "OLD-RECEIPT");
  assert.equal(detail.row.details.releases[0].kg, 50);
  assert.deepEqual(await f.asSystem("select id from billet_batches"), [{ id: legacyLot }]);
  assert.deepEqual(await f.asUser("select id from public.billet_batches", [], ids.inventory), [{ id: legacyLot }]);
  assert.deepEqual(await f.asUser("select id from public.billet_batches", [], ids.foreign), []);
  await assert.rejects(f.asUser("update public.billet_batches set available_weight_kg=0 where id=$1", [legacyLot], ids.owner),
    error => error.code === "42501" || (error.code === "55000" && error.message.includes('cannot update view "billet_batches"')));
  await assert.rejects(f.asUser("update private.billet_batches set available_weight_kg=0 where id=$1", [legacyLot], ids.owner), { code: "42501" });
  const [{ is_updatable }] = await f.asSystem("select is_updatable from information_schema.views where table_schema='public' and table_name='billet_batches'");
  assert.equal(is_updatable, "NO");
  const [{ source }] = await f.asSystem("select private.ap_records_referenced('private.billet_batches'::regclass,array[$1]::uuid[]) source", [legacyLot]);
  assert.equal(source, "incoming_stock_releases");
  assert.equal((await f.asSystem("select count(*)::int n from incoming_stock_releases"))[0].n, 1);
});

test("Measured receipt reaches on-hand stock and purchasing, including allocation and laboratory changes", async () => {
  await f.seed("update orders set production_profile_id=$2,production_quantity_kg=400,billet_diameter_required_inch=7 where id=$1", [ids.order, ids.profile]);
  await f.asSystem("select public.rebuild_order_billet_requirements($1)", [ids.order]);
  await f.seed(`insert into private.billet_batches(id,company_id,batch_number,alloy,temper,total_weight_kg,available_weight_kg,received_date,status)
    values($1,$2,'UNMAPPED-700','6063','T6',700,700,current_date,'available')`, [f.nextId(), ids.company]);
  const decision = await accept(80.003, "STOCK-READERS-MTC");
  const received = await f.apply(release(decision), ids.inventory);
  assert.equal(received.state, "confirmed", JSON.stringify(received));
  const snapshot = async (actor = ids.owner) => (await f.asUser("select public.get_stock_snapshot() stock", [], actor))[0].stock;
  const stock = await snapshot();
  assert.deepEqual([stock.billetKg, stock.billetPieceCount, stock.billetBatchCount, stock.billetUnmappedLegacyCount], [80.003, 2, 1, 1]);
  assert.deepEqual(stock.billetByAlloy, [{ alloy: "6063", kg: 80.003 }]);
  assert.equal((await snapshot(ids.foreign)).billetKg, 0);
  assert.deepEqual(await f.asUser("select id from private.fs_physical_billet_balances", [], ids.foreign), []);
  await assert.rejects(f.asUser("select * from private.fs_purchasing_billet_stock($1,'6063',7)", [ids.company], ids.foreign), { code: "42501" });

  const control = async (name, payload, actor = ids.inventory) =>
    (await f.asUser("select public.control_command($1,$2) result", [name, payload], actor))[0].result;
  const preview = () => control("preview", { request_id: f.nextId(), mutation: { action: "plan.generate", note } });
  const commit = prepared => control("commit", { request_id: prepared.request_id, fingerprint: prepared.fingerprint });
  const plan = async () => (await f.asSystem("select private.control_billet_plan($1) plan", [ids.company]))[0].plan.shortages[0];
  const prepared = await preview();
  assert.equal((await commit(prepared)).state, "confirmed");
  const purchasing = await control("list", { view: "procurement", state: "all" });
  const details = purchasing.rows[0].details;
  assert.deepEqual([details.free_stock_kg, details.covering_stock_kg], [80.003, 80.003]);
  assert.equal(details.net_shortage_kg, Math.round((details.demand_kg - 80.003) * 1000) / 1000);
  assert.match(details.warnings.join(" "), /1 historical 6063 lot.*need physical reconciliation/);

  const [{ id: piece }] = await f.asSystem("select id from foundry_billets where outsourced_batch_id=$1 order by billet_number limit 1", [received.request_id]);
  await f.asUser("select public.allocate_billet_to_order($1,$2)", [piece, ids.order], ids.productionManager);
  assert.equal((await snapshot()).billetKg, 80.003);
  assert.equal((await plan()).free_stock_kg, 46.001);

  const stale = await preview();
  const [{ due }] = await f.asSystem("select (private.ist_today()+3)::text due");
  const sample = { action: "lab.request", sample_ref: "STOCK-READER-HOLD", material_kind: "purchased_billet_lot",
    canonical_outsourced_batch_id: received.request_id, lab_vendor_id: ids.vendor,
    tests: [{ code: "hardness", method: "Fixture method H rev 1" }], promised_date: due, note };
  const specialist = async (name, payload) =>
    (await f.asUser("select public.specialist_command($1,$2) result", [name, payload], ids.quality))[0].result;
  const review = await specialist("preview", { request_id: f.nextId(), mutation: sample });
  assert.equal((await specialist("commit", { request_id: review.request_id, fingerprint: review.fingerprint })).state, "confirmed");
  assert.equal((await plan()).free_stock_kg, 0);
  assert.equal((await snapshot()).billetKg, 80.003);
  assert.match((await commit(stale)).result.message, /source changed/);
});
