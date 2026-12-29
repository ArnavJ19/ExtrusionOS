import assert from "node:assert/strict";
import test from "node:test";
import { createAutopilotFixture, apIds as ids, istDay, nid } from "../scripts/lib/autopilot-batch1-fixture.mjs";

test("vendor custody settlement posts once to the original finishing ledger, and reversal preserves history", async t => {
  const f = await createAutopilotFixture();
  t.after(() => f.close());
  await f.start();
  const job = nid(8700), order = nid(8701), line = nid(8702), vendor = nid(8703), finish = nid(8704);
  // Seed the already completed upstream operation and vendor master. The
  // subcontract, measurement, adjustment and reversal are staff transactions.
  await f.db.exec("savepoint pilot_settlement_seed; set local session_replication_role=replica");
  await f.db.query("insert into orders(id,company_id,order_number,customer_id,order_date,expected_dispatch_date,priority,current_stage,manufacturing_weight_kg,requested_weight_kg,production_quantity_kg) values($1,$2,'SO-CUSTODY-PILOT',$3,current_date,current_date+10,'normal','order_confirmed',1000,1000,1000)", [order, ids.company, ids.customer2]);
  await f.db.query("insert into order_items(id,company_id,order_id,profile_id,item_description,quantity_pieces,length_per_piece_m,quantity_kg,section_weight_kg_per_m) values($1,$2,$3,$4,'Synthetic section',20,6,95,0.8)", [line, ids.company, order, ids.profile]);
  await f.db.query("insert into production_jobs(id,company_id,order_id,source_line_id,profile_id,status,planned_date,planned_quantity_kg,actual_quantity_kg,completed_at,job_number,finishing_type) values($1,$2,$3,$4,$5,'completed',current_date,95,95,now(),'PJ-CUSTODY-PILOT','powder_coating')", [job, ids.company, order, line, ids.profile]);
  await f.db.query("insert into vendors(id,company_id,vendor_name,vendor_type) values($1,$2,'Synthetic powder coater','powder_coating')", [vendor, ids.company]);
  await f.db.query("insert into finishing_jobs(id,company_id,order_id,production_job_id,finishing_type,input_weight_kg,status) values($1,$2,$3,$4,'powder_coating',95,'planned')", [finish, ids.company, order, job]);
  await f.db.exec("set local session_replication_role=origin; release savepoint pilot_settlement_seed");
  const transition = async (status, values = {}) => {
    const { version } = await f.one("select updated_at::text version from finishing_jobs where id=$1", [finish]);
    return f.asUser("select public.record_finishing_transition($1,$2,$3,$4,$5,$6,$7,$8,$9)",
      [finish, version, status, values.vendor ?? null, values.sent ?? null, values.received ?? null,
        values.accepted ?? null, values.rejected ?? null, values.remarks ?? null], ids.productionManager);
  };
  const control = (command, payload, actor = ids.inventory) => f.call("control_command", command, payload, actor);
  const preview = (mutation, actor = ids.inventory) => control("preview", { mutation, request_id: f.nextId() }, actor);
  const commit = (review, actor = ids.inventory) => control("commit", { request_id: review.request_id, fingerprint: review.fingerprint }, actor);
  const custody = async () => (await f.asUser("select public.get_finishing_custody($1) data", [finish], ids.inventory))[0].data;
  const vendorCustody = async () => (await f.asUser("select public.get_finishing_vendor_custody($1) data", [finish], ids.inventory))[0].data;
  const vendorLedger = async () => Number((await f.one("select a.observed_opening_quantity+coalesce(sum(m.quantity),0) kg from stock_ledger_accounts a left join stock_movements m on m.company_id=a.company_id and m.account_id=a.id where a.company_id=$1 and a.material_kind='finishing_vendor' and a.material_id=$2 group by a.id", [ids.company, finish])).kg);
  const detail = async () => (await control("detail", { view: "custody", id: finish })).row.details;
  const receipt = { received: istDay(0), accepted: 40, rejected: 50, remarks: "Measured partial receipt of 90 kg" };
  await transition("sent_to_vendor", { vendor, sent: istDay(-1) });
  await transition("received", receipt);
  await transition("rejected", receipt);
  assert.equal(Number((await custody()).vendor_kg), 5);
  assert.equal(Number((await detail()).unaccounted_kg), 5);

  const loss = { action: "custody.explain", job_id: finish, category: "process_loss", quantity_kg: 2,
    evidence: "Synthetic signed vendor process-loss weigh slip", note: "Reviewed actual measured process loss" };
  await assert.rejects(preview(loss, ids.sales), /not permitted/i);
  await assert.rejects(preview(loss, ids.foreign), /unavailable/i);
  await assert.rejects(f.asUser("update finishing_custody_adjustments set quantity_kg=1 where finishing_job_id=$1", [finish], ids.owner), { code: "42501" });
  const ownReview = await preview(loss, ids.productionManager);
  assert.equal((await commit(ownReview, ids.productionManager)).state, "rejected");
  const competing = await preview({ ...loss, quantity_kg: 5 }, ids.factory);
  const review = await preview(loss);
  assert.equal((await commit(review)).state, "confirmed");
  assert.equal((await commit(review)).state, "confirmed");
  assert.equal(Number((await detail()).unaccounted_kg), 3);
  assert.equal(Number((await custody()).vendor_kg), 3, "physical ledger must agree with the confirmed loss");
  assert.equal(Number((await vendorCustody()).outstanding_kg), 3, "the vendor-specific custody report must agree");
  assert.equal(await vendorLedger(), 3, "the separately tracked vendor stock account must agree");
  assert.equal((await commit(competing, ids.factory)).state, "rejected");
  const lossRow = await f.one("select id from finishing_custody_adjustments where finishing_job_id=$1 and category='process_loss'", [finish]);
  assert.equal(Number((await f.one("select count(*) n from stock_movements m join stock_ledger_accounts a on a.company_id=m.company_id and a.id=m.account_id where m.source_id=$1 and a.material_kind='finishing_vendor'", [lossRow.id])).n), 1);

  const returned = await preview({ ...loss, category: "returned_unprocessed", quantity_kg: 2,
    evidence: "Synthetic separate gate return receipt for unprocessed sections" });
  assert.equal((await commit(returned)).state, "confirmed");
  const claim = await preview({ ...loss, category: "lost_claimed", quantity_kg: 1, evidence: "Synthetic vendor loss claim reference" });
  assert.equal((await commit(claim)).state, "confirmed");
  const settled = await custody();
  assert.deepEqual([settled.vendor_kg, settled.accepted_kg, settled.rejected_in_custody_kg,
    settled.returned_unprocessed_kg, settled.documented_process_loss_kg, settled.claimed_loss_kg].map(Number), [0, 40, 50, 2, 2, 1]);
  assert.equal(Number((await detail()).unaccounted_kg), 0);
  assert.equal(Number((await vendorCustody()).outstanding_kg), 0);
  assert.equal(Number((await vendorCustody()).disputed_loss_kg), 1);
  assert.equal(await vendorLedger(), 0);
  // The claim stays an unresolved physical quantity. The return is held in
  // its own custody and cannot appear as approved finishing output.
  assert.equal(Number((await custody()).accepted_kg), 40);
  assert.equal(Number((await f.one("select output_weight_kg from finishing_jobs where id=$1", [finish])).output_weight_kg), 40);
  const balance = (await f.asUser("select public.get_metal_balance('finishing',$1) data", [finish], ids.inventory))[0].data.rows[0];
  assert.equal(Number(balance.unexplained_kg), 1, "a loss claim does not settle the unexplained metal");
  assert.equal(Number((await f.one("select count(*) n from stock_custody_events where source_id=$1", [lossRow.id])).n), 1);
  await assert.rejects(preview({ ...loss, quantity_kg: 0.001 }), /only 0 kg/i);
  const ownReversal = await preview({ action: "custody.reverse", id: lossRow.id, note: "Own synthetic adjustment correction" });
  assert.equal((await commit(ownReversal)).state, "rejected");
  const reversal = await preview({ action: "custody.reverse", id: lossRow.id, note: "Corrected synthetic slip identity" }, ids.factory);
  assert.equal((await commit(reversal, ids.factory)).state, "confirmed");
  assert.equal((await commit(reversal, ids.factory)).state, "confirmed");
  assert.equal(Number((await custody()).vendor_kg), 2);
  assert.equal(Number((await vendorCustody()).outstanding_kg), 2);
  assert.equal(await vendorLedger(), 2);
  const vendorHistory = await f.one("select count(*)::int n,sum(m.quantity) kg from stock_movements m join stock_ledger_accounts a on a.company_id=m.company_id and a.id=m.account_id where m.source_id=$1 and a.material_kind='finishing_vendor'", [lossRow.id]);
  assert.deepEqual([vendorHistory.n, Number(vendorHistory.kg)], [2, 0]);
  assert.equal(Number((await custody()).documented_process_loss_kg), 0);
  assert.equal(Number((await f.one("select count(*) n from stock_custody_events where source_id=$1", [lossRow.id])).n), 2);
  assert.ok((await f.one("select reversed_at from finishing_custody_adjustments where id=$1", [lossRow.id])).reversed_at);

  // Simulate an explanation written before the physical settlement trigger
  // existed. A later reviewed reversal must not invent an inbound movement.
  const legacy = nid(8705);
  await f.db.exec("savepoint legacy_explanation; set local session_replication_role=replica");
  await f.db.query("insert into finishing_custody_adjustments(id,company_id,finishing_job_id,category,quantity_kg,evidence,recorded_by) values($1,$2,$3,'process_loss',1,'Historical synthetic paper entry',$4)", [legacy, ids.company, finish, ids.inventory]);
  await f.db.exec("set local session_replication_role=origin; release savepoint legacy_explanation");
  assert.equal(Number((await custody()).legacy_unposted_adjustment_kg), 1);
  assert.equal(Number((await vendorCustody()).legacy_unposted_adjustment_kg), 1);
  const historicalBalance = (await f.asUser("select public.get_metal_balance('finishing',$1) data", [finish], ids.inventory))[0].data.rows[0];
  assert.equal(historicalBalance.state, "evidence_pending");
  const correctLegacy = await preview({ action: "custody.reverse", id: legacy, note: "Independently reviewed original paper explanation" }, ids.factory);
  assert.equal((await commit(correctLegacy, ids.factory)).state, "confirmed");
  assert.equal(Number((await custody()).legacy_unposted_adjustment_kg), 0);
  assert.equal(Number((await custody()).vendor_kg), 2);
  assert.equal(Number((await f.one("select count(*) n from stock_custody_events where source_id=$1", [legacy])).n), 0);
  await f.rollback();
});
