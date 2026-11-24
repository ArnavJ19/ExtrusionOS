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
  await assert.rejects(f.prepare(legacy, ids.inventory), /already exists/);
  assert.equal((await f.asSystem("select count(*)::int n from incoming_stock_releases"))[0].n, 1);
});
