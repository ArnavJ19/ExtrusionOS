import assert from "node:assert/strict";
import test from "node:test";
import { createCashFixture, cIds as ids, nid } from "../scripts/lib/autopilot-batch3-fixture.mjs";

test("maintenance category and spare minimum commands preserve tenant boundaries and retry identity", { timeout: 180_000 }, async () => {
  const f = await createCashFixture();
  try {
    await f.start();
    const machine = nid(99050), spare = nid(99051), request = nid(99052);
    await f.seed("insert into machines(id,company_id,machine_name,machine_code,machine_type,status) values($1,$2,'Consolidation press','MERGE-P','extrusion_press','active')", [machine, ids.company]);
    await f.seed("insert into maintenance_spare_parts(id,company_id,part_code,part_name,unit,current_stock,average_rate) values($1,$2,'MERGE-S','Seal','pcs',4,2)", [spare, ids.company]);
    const payload = { machine_id: machine, machine_type: "extrusion_press", issue: "Hydraulic leak", root_cause: "", action_taken: "", cost: 0, vendor: "", bill_number: "", bill_path: null, spare_id: null, spare_quantity: 0 };
    const save = (category, actor = ids.owner) => f.asUser("select public.save_maintenance_breakdown_category($1,$2,$3) id", [request, payload, category], actor);
    const [created] = await save("hydraulic");
    assert.deepEqual(await save("hydraulic"), [created]);
    assert.equal((await f.one("select failure_category from breakdown_logs where company_id=$1 and id=$2", [ids.company, created.id])).failure_category, "hydraulic");
    await assert.rejects(save("electrical"), /different category/i);
    await assert.rejects(save("mechanical", ids.sales), /permission/i);
    assert.equal(Number((await f.one("select count(*) n from breakdown_logs where company_id=$1 and machine_ref_id=$2", [ids.company, machine])).n), 1);

    const minimum = (value, critical, actor = ids.owner) => f.asUser("select public.set_maintenance_spare_minimum($1,$2,$3) id", [spare, value, critical], actor);
    await assert.rejects(minimum(1, true, ids.sales), /permission/i);
    await assert.rejects(minimum(1, true, ids.foreign), /unavailable|permission/i);
    await assert.rejects(minimum(-1, true), /valid spare minimum/i);
    await assert.rejects(minimum(1.2345, true), /valid spare minimum/i);
    assert.deepEqual(await minimum(2.125, true), [{ id: spare }]);
    const part = await f.one("select reorder_level,is_critical,current_stock from maintenance_spare_parts where id=$1", [spare]);
    assert.deepEqual([Number(part.reorder_level), part.is_critical, Number(part.current_stock)], [2.125, true, 4]);
    assert.equal(Number((await f.one("select count(*) n from audit_logs where company_id=$1 and entity_id=$2 and action='maintenance_spare_minimum_updated'", [ids.company, spare])).n), 1);
  } finally {
    await f.db.close();
  }
});
