import assert from "node:assert/strict";
import test from "node:test";
import { createCashFixture, cIds as ids, nid } from "../scripts/lib/autopilot-batch3-fixture.mjs";

test("Energy source registration, readings and linked expenses share one audited transaction", { timeout: 180_000 }, async () => {
  const fixture = await createCashFixture();
  try {
    await fixture.start();
    const request = nid(99760);
    const command = (operation, payload, key = request, actor = ids.productionManager) =>
      fixture.asUser("select public.apply_energy_command($1,$2,$3) result", [key, operation, payload], actor)
        .then(([row]) => row.result);
    const reading = {
      source: { kind: "new", name: "Dry run power meter", energy_type: "electricity", unit: "kWh" },
      machine: "Press test meter", reading_date: "2026-11-19", opening: 100.01, closing: 100.51, production_kg: 4, rate: 2.01,
    };
    await assert.rejects(command("record_reading", { ...reading, opening: 100.001 }), /decimal/i);
    await assert.rejects(command("record_reading", { ...reading, production_kg: -1 }), /decimal/i);
    await assert.rejects(command("record_reading", { ...reading, closing: 100 }), /closing reading/i);
    await assert.rejects(command("record_reading", { ...reading, recorded_by: ids.owner }), /invalid energy fields/i);
    await assert.rejects(command("record_reading", reading, request, ids.sales), { code: "42501" });
    await assert.rejects(command("record_reading", { ...reading,
      opening: 0, closing: 9999999999.99, rate: 99999999.99 }), /amount exceeds/i);
    assert.equal((await fixture.one("select count(*) n from energy_sources where company_id=$1", [ids.company])).n, 0);

    const saved = await command("record_reading", reading);
    assert.deepEqual(await command("record_reading", reading), saved);
    await assert.rejects(command("record_reading", { ...reading, closing: 102 }), /already used/i);
    assert.equal(saved.consumption, 0.5);
    assert.equal(saved.total_cost, 1.01);
    assert.equal(saved.cost_per_kg, 0.2525);
    const persisted = await fixture.one(`select r.energy_source_id,r.recorded_by,e.id expense_id,e.total_amount,e.source_record_id
      from energy_readings r join expense_ledger e on e.id=r.expense_ledger_id where r.id=$1`, [saved.id]);
    assert.equal(persisted.recorded_by, ids.productionManager);
    assert.equal(Number(persisted.total_amount), 1.01);
    assert.equal(persisted.source_record_id, saved.id);
    assert.equal((await fixture.one(`select count(*) n from expense_ledger where source_table='energy_readings'
      and source_record_id=$1`, [saved.id])).n, 1);
    assert.equal((await fixture.one(`select count(*) n from audit_logs_enterprise where entity_id=$1
      and action_type='insert_energy_readings' and actor_user_id=$2`, [saved.id, ids.productionManager])).n, 1);

    const rate = (expected_rate, next, key, actor) => command("reading_rate", { id: saved.id, expected_rate, rate: next }, key, actor);
    assert.equal((await rate(2.01, 2.03, nid(99761))).total_cost, 1.02);
    assert.deepEqual(await rate(2.01, 2.03, nid(99761)), { ...saved, rate_per_unit: 2.03, total_cost: 1.02, cost_per_kg: 0.255 });
    await assert.rejects(rate(2.01, 2.04, nid(99762)), /changed since/i);
    await assert.rejects(rate(2.03, 3, nid(99763), ids.foreign), /reading is unavailable/i);
    await assert.rejects(fixture.asUser("update energy_readings set total_cost=0 where id=$1", [saved.id], ids.owner), { code: "42501" });
    await assert.rejects(fixture.asUser("update energy_sources set is_active=false where id=$1", [persisted.energy_source_id], ids.owner), { code: "42501" });

    await fixture.asUser("select public.transition_expense_approval($1,'approve',null)", [persisted.expense_id], ids.owner);
    await assert.rejects(rate(2.03, 2.07, nid(99769)), /approved and locked/i);
    assert.equal(Number((await fixture.one("select total_cost from energy_readings where id=$1", [saved.id])).total_cost), 1.02);
    assert.equal(Number((await fixture.one("select total_amount from expense_ledger where id=$1", [persisted.expense_id])).total_amount), 1.02);

    const sourceRate = (expected_rate, next, key) => command("source_rate", { id: persisted.energy_source_id, expected_rate, rate: next }, key);
    assert.equal((await sourceRate(2.01, 3.25, nid(99764))).default_rate_per_unit, 3.25);
    await assert.rejects(sourceRate(2.01, 3.5, nid(99765)), /changed since/i);
    await assert.rejects(command("save_source", { name: reading.source.name, energy_type: "diesel", unit: "litres", rate: 3 }, nid(99766)), /already exists/i);
    await assert.rejects(command("record_reading", { ...reading,
      source: { kind: "existing", id: persisted.energy_source_id } }, nid(99767), ids.foreign), /source is unavailable/i);

    const zero = await command("record_reading", { ...reading, source: { kind: "existing", id: persisted.energy_source_id },
      closing: reading.opening, production_kg: 0 }, nid(99768));
    assert.equal(zero.consumption, 0);
    assert.equal(zero.total_cost, 0);
    assert.equal(zero.cost_per_kg, null);
    const row = await fixture.one("select expense_ledger_id,unit from energy_readings where id=$1", [zero.id]);
    assert.equal(row.expense_ledger_id, null);
    assert.equal(row.unit, "kWh");
  } finally {
    await fixture.db.close();
  }
});
