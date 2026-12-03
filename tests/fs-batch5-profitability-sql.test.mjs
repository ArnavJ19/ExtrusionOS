import assert from "node:assert/strict";
import test from "node:test";
import { createCashFixture, cIds as ids, nid } from "../scripts/lib/autopilot-batch3-fixture.mjs";

test("Profitability acknowledgement is an audited finance action with one result per alert", { timeout: 180_000 }, async () => {
  const fixture = await createCashFixture();
  try {
    await fixture.start();
    const alert = nid(99790);
    await fixture.db.query(`insert into profitability_alerts(id,company_id,alert_type,severity,entity_type,entity_name,description)
      values($1,$2,'negative_margin','warning','order','Synthetic order','Synthetic local alert')`, [alert, ids.company]);
    const acknowledge = (actor, id = alert) => fixture.asUser("select public.acknowledge_profitability_alert($1) id", [id], actor);
    await assert.rejects(acknowledge(ids.sales), { code: "42501" });
    await assert.rejects(acknowledge(ids.foreign), { code: "23503" });
    await assert.rejects(acknowledge(ids.owner, nid(99791)), { code: "23503" });
    await assert.rejects(fixture.asUser("update profitability_alerts set is_acknowledged=true where id=$1", [alert], ids.owner), { code: "42501" });
    assert.deepEqual(await acknowledge(ids.accounts), [{ id: alert }]);
    assert.deepEqual(await acknowledge(ids.accounts), [{ id: alert }]);
    assert.deepEqual(await acknowledge(ids.admin), [{ id: alert }]);
    assert.equal((await fixture.one("select is_acknowledged from profitability_alerts where id=$1", [alert])).is_acknowledged, true);
    const audits = (await fixture.db.query(`select actor_user_id,new_value from audit_logs_enterprise
      where entity_id=$1 and action_type='update_profitability_alerts'`, [alert])).rows;
    assert.deepEqual(audits, [{ actor_user_id: ids.accounts, new_value: { is_acknowledged: true } }]);
  } finally {
    await fixture.db.close();
  }
});
