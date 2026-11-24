import assert from "node:assert/strict";
import test from "node:test";
import { createNov5Fixture, nids as ids, nid } from "../scripts/lib/nov-batch5-fixture.mjs";
import { specialistMutationSchema } from "../lib/workflow/specialist.ts";

const purchased = nid(99300), otherLot = nid(99302), otherBillet = nid(99303);
const castHeat = nid(99304), castBillet = nid(99305), inactive = nid(99307);
const note = "Synthetic evidence from the labelled laboratory sample";
const tests = [{ code: "hardness", method: "Fixture method H rev 1" }, { code: "tensile", method: "Fixture method T rev 1" }];

test("A reviewed laboratory hold follows its exact physical billet lot into allocation and the stock ledger", { timeout: 180_000 }, async () => {
  const f = await createNov5Fixture();
  try {
    await f.start();
    const accepted = await f.apply({ action: "incoming.dispose", receipt_line_id: ids.receiptLine, disposition: "accept",
      quantity: 65.670, certificate_ref: "LAB-MTC", evidence: "Reviewed synthetic mill test certificate", note }, ids.quality);
    assert.equal(accepted.state, "confirmed");
    const [decision] = await f.asSystem("select id from incoming_dispositions where receipt_line_id=$1", [ids.receiptLine]);
    const intake = await f.prepare({ action: "incoming.release_physical", receipt_line_id: ids.receiptLine,
      receipt_acceptance_id: decision.id, receipt_lot_label: "LAB-PURCHASED", heat_number: "LAB-HEAT", alloy: "6063", temper: "T6",
      diameter_inch: 7, diameter_mm: 178, length_mm: 1000, billet_weights_kg: [65.670], note }, ids.inventory, purchased);
    const received = await f.commit(intake, ids.inventory);
    assert.equal(received.state, "confirmed", JSON.stringify(received));
    const [{ id: billet }] = await f.asSystem("select id from foundry_billets where outsourced_batch_id=$1", [purchased]);
    const [{ batch_number: purchasedNumber }] = await f.asSystem("select batch_number from outsourced_billet_batches where id=$1", [purchased]);
    {
      const [lot, piece, label] = [otherLot, otherBillet, "LAB-OTHER"];
      await f.seed(`insert into outsourced_billet_batches(id,company_id,batch_number,vendor_id,alloy,temper,billet_count,
        billet_diameter_inch,billet_diameter_mm,billet_length_mm,weight_kg,status)
        values($1,$2,$3,$4,'6063','T6',1,7,178,1000,65.670,'received')`, [lot, ids.company, label, ids.vendor]);
      await f.asSystem(`insert into foundry_billets(id,company_id,outsourced_batch_id,source_type,billet_code,billet_number,billet_diameter_inch,
        billet_diameter_mm,billet_length_mm,alloy,temper,weight_kg,status)
        values($1,$2,$3,'outsourced',$4,1,7,178,1000,'6063','T6',65.670,'cast')`, [piece, ids.company, lot, `${label}-1`]);
    }
    await f.seed(`insert into foundry_batches(id,company_id,batch_number,furnace_number,batch_sequence,alloy,temper,billet_length_mm,billet_diameter_mm,billet_count,status)
      values($1,$2,'LAB-CAST','F1',99304,'6063','T6',1000,127,1,'ready')`, [castHeat, ids.company]);
    await f.seed(`insert into foundry_billets(id,company_id,foundry_batch_id,source_type,billet_code,billet_number,billet_diameter_inch,
      billet_diameter_mm,billet_length_mm,alloy,temper,weight_kg,status)
      values($1,$2,$3,'in_house','LAB-CAST-1',1,5,127,1000,'6063','T6',34.204,'cast')`, [castBillet, ids.company, castHeat]);
    await f.seed("update orders set production_profile_id=$2,production_quantity_kg=400,billet_diameter_required_inch=7 where id=$1", [ids.order, ids.profile]);
    await f.asSystem("select public.rebuild_order_billet_requirements($1)", [ids.order]);
    assert.equal((await f.asSystem("select billets_required from order_billet_requirements where order_id=$1", [ids.order]))[0].billets_required, 2);
    await f.seed(`insert into app_users(id,company_id,full_name,email,role,is_active) values($1,$2,'Inactive fixture','inactive@physical.invalid','quality',false)`, [inactive, ids.company]);

    const [dates] = await f.asSystem("select (private.ist_today()+3)::text as due");
    const lab = async (command, payload, actor = ids.quality) =>
      (await f.asUser("select public.specialist_command($1,$2) result", [command, payload], actor))[0].result;
    const prepare = (mutation, actor = ids.quality, request_id = f.nextId()) => lab("preview", { mutation, request_id }, actor);
    const commit = async (preview, actor = ids.quality) => {
      const result = await lab("commit", { request_id: preview.request_id, fingerprint: preview.fingerprint }, actor);
      assert.equal(result.state, "confirmed", JSON.stringify(result));
      return result.request_id;
    };
    const apply = async (mutation, actor = ids.quality) => commit(await prepare(mutation, actor), actor);
    const request = (sample_ref, overrides = {}) => ({
      action: "lab.request", sample_ref, material_kind: "purchased_billet_lot", canonical_outsourced_batch_id: purchased,
      lab_vendor_id: ids.vendor, tests, promised_date: dates.due, note, ...overrides
    });
    const history = async (lot = purchased, actor = ids.quality, kind = "purchased_billet_lot", page = 1) =>
      (await f.asUser("select public.get_physical_billet_laboratory($1,$2,$3) result", [kind, lot, page], actor))[0].result;
    const allocate = (piece = billet) => f.asUser("select public.allocate_billet_to_order($1,$2)", [piece, ids.order], ids.productionManager);
    const storesMovements = () => f.asSystem(`select count(m.id)::int movements,coalesce(sum(m.quantity),0)::text kg
      from stock_ledger_accounts a left join stock_movements m on (m.company_id,m.account_id)=(a.company_id,a.id)
      where a.company_id=$1 and a.foundry_billet_id=$2`, [ids.company, billet]).then(([row]) => row);
    const status = piece => f.asSystem("select status from foundry_billets where id=$1", [piece]).then(([row]) => row.status);
    const sendSample = async (id, reference) => {
      await apply({ action: "lab.custody", id, stage: "dispatched", reference: "Synthetic sample label", note });
      await apply({ action: "lab.custody", id, stage: "received", reference, note });
    };
    const result = (id, test_code, lab_outcome = "pass") => apply({
      action: "lab.result", id, test_code, statement: "Synthetic laboratory observation", lab_outcome, report_ref: "LAB-TEST-REF"
    });

    const valid = request("LAB-A");
    assert.equal(specialistMutationSchema.safeParse(valid).success, true);
    const wrongKey = { ...valid, canonical_foundry_batch_id: castHeat };
    assert.equal(specialistMutationSchema.safeParse(wrongKey).success, false);
    await assert.rejects(prepare(wrongKey), /select the exact material/i);
    const chosen = await lab("lookup", { kind: "purchased_billet_lot", search: purchasedNumber });
    assert.deepEqual(chosen.map(row => row.value), [purchased]);
    assert.deepEqual((await lab("lookup", { kind: "cast_billet_lot", selected_id: castHeat })).map(row => row.value), [castHeat]);
    assert.deepEqual(await lab("lookup", { kind: "purchased_billet_lot", selected_id: purchased }, ids.foreign), []);
    assert.equal(await history(purchased, ids.foreign), null);
    for (const actor of [ids.viewer, ids.sales, ids.dealer, inactive]) {
      await assert.rejects(history(purchased, actor), { code: "42501" });
      await assert.rejects(prepare(valid, actor), { code: "42501" });
    }
    await assert.rejects(prepare(valid, ids.foreign), /choose a physical lot from this company/i);
    await assert.rejects(f.asUser("select id from lab_requests", [], ids.quality), { code: "42501" });

    const startingLedger = await storesMovements();
    const a = await prepare(valid, ids.factory);
    assert.match(a.review.facts.Material, new RegExp(purchasedNumber));
    assert.match(a.review.effect, /holds its future allocation/i);
    assert.equal((await history()).held, false);
    const aId = await commit(a, ids.factory);
    assert.equal(await commit(a, ids.factory), aId);
    const aRow = await lab("detail", { view: "lab", id: aId });
    assert.equal(aRow.row.source_href, `/foundry/outsourced-billets/${purchased}`);
    assert.equal(aRow.row.details.physical_lot, purchasedNumber);
    assert.equal((await history()).held, true);
    assert.equal((await history(otherLot)).held, false);
    assert.equal((await history(purchased, ids.inventory, "purchased_billet_lot", 2)).rows.length, 0);
    await assert.rejects(f.asSystem("update lab_requests set canonical_outsourced_batch_id=$2 where id=$1", [aId, otherLot]), /sample and its tests are fixed/i);
    await assert.rejects(f.asUser("select public.get_manual_billet_allocation_options($1)", [billet], ids.productionManager), /held for laboratory review/i);
    await assert.rejects(allocate(), /held for laboratory review/i);
    await f.asSystem("select public.allocate_billets_by_priority($1)", [ids.company], ids.productionManager);
    assert.deepEqual([await status(billet), await status(otherBillet)], ["cast", "allocated"]);
    assert.deepEqual(await storesMovements(), startingLedger);

    await sendSample(aId, "LAB-A");
    await result(aId, "hardness", "fail");
    await apply({ action: "lab.stop", id: aId, outcome: "cancelled", note });
    assert.equal((await history()).held, true, "a cancelled request with laboratory evidence still holds the lot");
    await assert.rejects(prepare(request("LAB-A", { tests: tests.slice(1) })), /retain its recorded tests/i);
    const repeat = await apply(request("lab-a", { tests: [...tests].reverse() }));
    await sendSample(repeat, "LAB-A");
    await result(repeat, "hardness", "fail");
    await result(repeat, "tensile");
    await assert.rejects(prepare({ action: "lab.review", id: repeat, decision: "release", note }), /Not passing: hardness fail/);
    const retry = await apply({ action: "lab.review", id: repeat, decision: "retest", retest_promised_date: dates.due, note });
    const [retest] = await f.asSystem("select retest_of,billet_batch_id,canonical_outsourced_batch_id,tests from lab_requests where id=$1", [retry]);
    assert.deepEqual(retest, { retest_of: repeat, billet_batch_id: null, canonical_outsourced_batch_id: purchased, tests: [...tests].reverse() });
    const extra = await apply(request("LAB-B", { tests: tests.slice(1) }));
    await sendSample(retry, "lab-a");
    await result(retry, "hardness");
    await result(retry, "tensile");
    assert.equal((await history()).held, true, "passing report needs internal release");
    await assert.rejects(prepare({ action: "lab.review", id: retry, decision: "release", note }, ids.factory), { code: "42501" });
    await apply({ action: "lab.review", id: retry, decision: "release", note });
    await assert.rejects(allocate(), /held for laboratory review/i);
    await apply({ action: "lab.stop", id: extra, outcome: "cancelled", note });
    assert.equal((await history()).held, false);
    await allocate();
    assert.equal(await status(billet), "allocated");
    assert.deepEqual(await storesMovements(), startingLedger);

    await f.seed("update foundry_billets set production_job_id=$2 where id=$1", [billet, ids.job1]);
    const newHold = await apply(request("LAB-DURING-ALLOCATION"));
    const issue = () => f.asUser("select public.issue_production_billets($1,$2::uuid[]) count", [ids.job1, [billet]], ids.productionManager);
    await assert.rejects(issue(), /held for laboratory review/i);
    await apply({ action: "lab.stop", id: newHold, outcome: "cancelled", note });
    assert.equal((await issue())[0].count, 1);
    assert.equal(await status(billet), "issued");
    const issuedLedger = await storesMovements();
    assert.equal(issuedLedger.movements, startingLedger.movements + 1);
    assert.equal(Number(startingLedger.kg) - Number(issuedLedger.kg), 65.670);
    assert.equal((await f.asSystem("select count(*)::int n from production_billet_issues where billet_id=$1", [billet]))[0].n, 1);

    await f.seed("update production_jobs set status='in_progress',machine_id=$2 where id=$1", [ids.job1, ids.press1]);
    const session = f.nextId();
    await f.seed("insert into workstation_sessions(id,company_id,operator_id,machine_id,expires_at) values($1,$2,$3,$4,now()+interval '1 hour')",
      [session, ids.company, ids.production, ids.press1]);
    const pressHold = await apply(request("LAB-AT-PRESS"));
    const pushId = f.nextId();
    const push = () => f.asUser("select public.ap_press('push',$1) result", [
      { id: pushId, job_id: ids.job1, session_id: session }
    ], ids.production).then(([row]) => row.result);
    await assert.rejects(push(), /held for laboratory review/i);
    assert.equal((await f.asSystem("select count(*)::int n from production_push_events where id=$1", [pushId]))[0].n, 0);
    await apply({ action: "lab.stop", id: pressHold, outcome: "cancelled", note });
    const pushEvent = await push();
    assert.equal(pushEvent.state, "recorded");
    assert.equal(pushEvent.billet_kg_basis, "linked_billet");
    assert.equal(Number(pushEvent.billet_kg), 65.670);
    assert.equal((await push()).state, "replayed");
    assert.deepEqual(await storesMovements(), issuedLedger);

    const { canonical_outsourced_batch_id: ignored, ...castRequest } = request("LAB-CAST-SAMPLE", {
      material_kind: "cast_billet_lot", canonical_foundry_batch_id: castHeat
    });
    assert.equal(ignored, purchased);
    const castId = await apply(castRequest);
    const castDetail = await lab("detail", { view: "lab", id: castId });
    assert.equal(castDetail.row.source_href, `/foundry/${castHeat}`);
    assert.equal((await history(castHeat, ids.quality, "cast_billet_lot")).held, true);
    assert.equal((await history(otherLot)).held, false);
  } finally {
    await f.close();
  }
});
