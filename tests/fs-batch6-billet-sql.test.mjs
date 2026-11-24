import assert from "node:assert/strict";
import test from "node:test";
import { createNov5Fixture, nids as ids, nid } from "../scripts/lib/nov-batch5-fixture.mjs";

test("A released receipt supplies billet identity evidence without creating metal", { timeout: 180_000 }, async () => {
  const f = await createNov5Fixture();
  try {
    await f.start();
    const legacy = nid(99200), lot = nid(99201), billet = nid(99202), decision = nid(99203);
    await f.seed("insert into billet_batches(id,company_id,batch_number,supplier_id,alloy,temper,diameter_mm,total_weight_kg,available_weight_kg,received_date,status) values($1,$2,'FS6-LEGACY',$3,'6063','T5',178,65.670,65.670,current_date,'available')", [legacy, ids.company, ids.vendor]);
    await f.seed("insert into incoming_dispositions(id,company_id,receipt_line_id,disposition,quantity,certificate_ref,evidence,decided_by,decided_role) values($1,$2,$3,'accept',65.670,'CERT-FS6','Synthetic certificate review',$4,'quality')", [decision, ids.company, ids.receiptLine, ids.quality]);
    await f.seed("insert into incoming_stock_releases(company_id,receipt_line_id,billet_batch_id,quantity_kg,released_by) values($1,$2,$3,65.670,$4)", [ids.company, ids.receiptLine, legacy, ids.inventory]);
    await f.seed(`insert into outsourced_billet_batches(id,company_id,batch_number,vendor_id,received_date,alloy,temper,billet_count,
      billet_diameter_inch,billet_diameter_mm,billet_length_mm,weight_kg,status) values($1,$2,'FS6-PURCHASED',$3,current_date,'6063','T5',1,7,178,1000,65.670,'received')`, [lot, ids.company, ids.vendor]);
    await f.seed(`insert into foundry_billets(id,company_id,outsourced_batch_id,source_type,billet_code,billet_number,billet_diameter_inch,
      billet_diameter_mm,billet_length_mm,alloy,temper,weight_kg,status) values($1,$2,$3,'outsourced','FS6-PHYSICAL',1,7,178,1000,'6063','T5',65.670,'cast')`, [billet, ids.company, lot]);

    const reconcile = (length, certificate, actor = ids.inventory) => f.asUser("select public.reconcile_receipt_billet_identity($1,$2,$3,$4,'Verified physical lot against the synthetic receipt') id", [legacy, lot, length, certificate], actor).then(([row]) => row.id);
    await assert.rejects(reconcile(1000,"CERT-FS6",ids.viewer), { code: "42501" });
    await assert.rejects(reconcile(1000,"CERT-OTHER"), /no current acceptance/i);
    await assert.rejects(reconcile(999,"CERT-FS6"), /must resolve to the same physical lot/i);
    const record = async () => (await f.db.query("select length_mm,identity_receipt_disposition_id from billet_batches where id=$1", [legacy])).rows[0];
    assert.deepEqual(await record(), { length_mm: null, identity_receipt_disposition_id: null });
    const mapping = await reconcile(1000,"CERT-FS6");
    assert.equal(await reconcile(1000,"CERT-FS6"), mapping);
    const stored = await record();
    assert.equal(Number(stored.length_mm), 1000);
    assert.equal(stored.identity_receipt_disposition_id, decision);
    assert.equal((await f.db.query("select count(*) n from foundry_billets where outsourced_batch_id=$1", [lot])).rows[0].n, 1);
    assert.equal((await f.db.query("select count(*) n from audit_logs where action='billet_receipt_identity_evidence' and entity_id=$1", [legacy])).rows[0].n, 1);
    const incoming = await f.command("detail", { view: "incoming", id: ids.receiptLine }, ids.quality);
    assert.equal(incoming.row.details.releases[0].physical_lot, "FS6-PURCHASED");
    assert.equal(incoming.row.details.releases[0].physical_href, `/foundry/outsourced-billets/${lot}`);

    // Model a historical reversal even if the normal incoming command's quantity guard would refuse it.
    await f.seed("update incoming_dispositions set reversed_at=now(),reversed_by=$2 where id=$1", [decision, ids.quality]);
    await assert.rejects(reconcile(1000,"CERT-FS6"), /no current acceptance/i);
    const [review] = await f.asUser("select public.get_billet_identity_reconciliation(1,'FS6-LEGACY') result", [], ids.inventory);
    assert.equal(review.result.rows[0].linked_quality_state, "incoming_hold");
    await f.db.exec("savepoint held_certificate");
    try {
      await assert.rejects(f.db.query("update foundry_billets set status='allocated',order_id=$2 where id=$1", [billet, ids.order]), /receipt certificate acceptance was reversed/i);
    } finally { await f.db.exec("rollback to savepoint held_certificate; release savepoint held_certificate"); }
    assert.equal((await f.db.query("select status from foundry_billets where id=$1", [billet])).rows[0].status, "cast");
  } finally {
    await f.db.close();
  }
});
