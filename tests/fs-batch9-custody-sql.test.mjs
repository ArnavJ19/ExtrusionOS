import assert from "node:assert/strict";
import test from "node:test";
import { createNov10Fixture, nids as ids, nid } from "../scripts/lib/nov-batch10-fixture.mjs";

test("custody signoff and foundry commands retain the evaluated stock and staff identity", { timeout: 150_000 }, async t => {
  const f = await createNov10Fixture();
  const sql = async (statement, parameters = []) => (await f.db.query(statement, parameters)).rows;
  const as = (actor, statement, parameters = []) => f.asUser(statement, parameters, actor);
  try {
    await f.start();
    await t.test("opening signoff requires an exact reviewed position, quantity and authorized staff member", async () => {
      const [{ ledger }] = await as(ids.inventory, "select public.get_finished_stock_ledger($1,1) ledger", [ids.stockHold]);
      const [{ total_weight_kg, quantity_pieces, length_m }] = await sql(
        "select total_weight_kg,quantity_pieces,length_m from profile_stock_batches where id=$1", [ids.stockHold]);
      assert.equal(ledger.state, "observed_opening");
      const note = "Signed count sheet FS9-013 and checked custody";
      const request = nid(9899);
      const verify = (actor, custody = ledger.custody, weight = total_weight_kg, version = ledger.latest_event_id) => as(actor,
        "select public.verify_finished_stock_opening($1,$2,$3,$4,$5,$6,$7,$8) id",
        [ids.stockHold, request, version, custody, weight, quantity_pieces, length_m, note]);
      await assert.rejects(verify(ids.dispatch), { code: "42501" });
      await assert.rejects(verify(ids.inventory, "recorded:wrong rack"), { code: "40001" });
      await assert.rejects(verify(ids.inventory, ledger.custody, 71.999), /must reconcile/i);
      await assert.rejects(verify(ids.inventory, ledger.custody, total_weight_kg, nid(9888)), /stock moved/i);
      assert.deepEqual(await verify(ids.inventory), [{ id: request }]);
      assert.deepEqual(await verify(ids.inventory), [{ id: request }]);
      const [recorded] = await sql("select actor_staff_id,evidence from stock_opening_verifications where request_id=$1", [request]);
      assert.deepEqual(recorded, { actor_staff_id: ids.inventory, evidence: note });
      assert.equal((await as(ids.inventory, "select public.get_finished_stock_ledger($1,1)->>'state' state", [ids.stockHold]))[0].state, "verified_opening");
    });

    await t.test("foundry receipts require a reviewed command and replay only the original input", async () => {
      const values = { item_type: "aluminum_ingot", weight_kg: 7.125, unit: "kg", source_origin: "Synthetic FS9 receipt",
        quantity: 1, rate: 0, status: "available", notes: "Original weighment" };
      const save = (actor, request, input, recordId = null, version = null) => as(actor,
        "select public.save_foundry_record('external_source',$1,$2,$3,$4) id", [request, recordId, version, input]);
      await assert.rejects(save(ids.dispatch, nid(9900), values), { code: "42501" });
      await assert.rejects(save(ids.owner, nid(9900), { ...values, company_id: ids.company }), { code: "22023" });
      await assert.rejects(save(ids.owner, nid(9900), { ...values, available_weight_kg: 100 }), { code: "22023" });
      await assert.rejects(as(ids.owner, "update foundry_external_aluminium_sources set weight_kg=10 where id=$1", [nid(9900)]), { code: "42501" });
      const [{ id }] = await save(ids.owner, nid(9900), values);
      assert.deepEqual(await save(ids.owner, nid(9900), values), [{ id }]);
      await assert.rejects(save(ids.owner, nid(9900), { ...values, notes: "Reused key" }), { code: "23505" });
      const [before] = await sql("select company_id,created_by,available_weight_kg::float8 kg,updated_at::text version from foundry_external_aluminium_sources where id=$1", [id]);
      assert.equal(before.company_id, ids.company);
      assert.equal(before.created_by, ids.owner);
      assert.equal(before.kg, 7.125);
      await assert.rejects(save(ids.owner, nid(9901), { notes: "Corrected weighment note" }, id, "2026-11-01"), { code: "40001" });
      assert.deepEqual(await save(ids.owner, nid(9901), { notes: "Corrected weighment note" }, id, before.version), [{ id }]);
      const audit = await sql("select action,actor_id from audit_logs where entity_id=$1 and action like 'foundry_record_%' order by action", [id]);
      assert.deepEqual(audit, [
        { action: "foundry_record_created", actor_id: ids.owner }, { action: "foundry_record_updated", actor_id: ids.owner }
      ]);
    });
  } finally {
    await f.rollback();
    await f.close();
  }
});
