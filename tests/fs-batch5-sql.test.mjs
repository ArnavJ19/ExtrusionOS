import assert from "node:assert/strict";
import test from "node:test";
import { createCashFixture, cIds as i, nid } from "../scripts/lib/autopilot-batch3-fixture.mjs";

test("Maintenance breakdown and spare issue commit together, with one result per request", { timeout: 300_000 }, async () => {
  const f = await createCashFixture();
  try {
    await f.start();
    const machine = nid(99500), spare = nid(99501), request = nid(99502);
    await f.db.query(`insert into machines(id,company_id,machine_name,machine_code,machine_type,status)
      values($1,$2,'Maintenance fixture press','FS5-P','extrusion_press','active')`, [machine, i.company]);
    await f.db.query(`insert into maintenance_spare_parts(id,company_id,part_code,part_name,unit,current_stock,average_rate)
      values($1,$2,'FS5-S','Seal','pcs',3,2.67)`, [spare, i.company]);
    const payload = { machine_id: machine, machine_type: "extrusion_press", issue: "Oil leak",
      cost: 1.01, bill_number: "FS5-1", spare_id: spare, spare_quantity: 1.5 };
    const write = (data, actor = i.owner, key = request) =>
      f.asUser("select public.save_maintenance_record($1,'breakdown',$2) id", [key, data], actor);

    await assert.rejects(write({ ...payload, spare_quantity: 4 }), /insufficient spare part stock/i);
    assert.equal((await f.one("select count(*) n from breakdown_logs where machine_ref_id=$1", [machine])).n, 0);
    assert.equal((await f.one("select count(*) n from expense_ledger where source_record_id in (select id from breakdown_logs where machine_ref_id=$1)", [machine])).n, 0);
    await assert.rejects(write(payload, i.sales), /permission denied/i);
    await assert.rejects(write({ ...payload, company_id: i.foreignCompany }), /invalid maintenance fields/i);
    await assert.rejects(write({ ...payload, bill_number: null, bill_path: `${i.company}/breakdowns/${request}-missing.pdf` }), /bill upload/i);
    await assert.rejects(f.asUser("insert into maintenance_schedules(company_id,machine_ref_id) values($1,$2)", [i.company, machine], i.owner), /permission denied/i);

    const [{ id }] = await write(payload);
    assert.deepEqual(await write(payload), [{ id }]);
    await assert.rejects(write({ ...payload, issue: "Different request contents" }), /request was already used/i);
    const usage = await f.one("select id,quantity_used,amount from breakdown_spare_part_usage where breakdown_id=$1", [id]);
    assert.equal(Number(usage.quantity_used), 1.5);
    assert.equal(Number(usage.amount), 4.01);
    assert.equal(Number((await f.one("select current_stock from maintenance_spare_parts where id=$1", [spare])).current_stock), 1.5);

    const trace = await f.one(`select a.observed_opening_quantity, m.quantity, m.movement_type, m.source_id, m.actor_id
      from stock_ledger_accounts a join stock_movements m on m.account_id=a.id
      where a.maintenance_spare_part_id=$1`, [spare]);
    assert.equal(Number(trace.observed_opening_quantity), 3);
    assert.equal(Number(trace.quantity), -1.5);
    assert.equal(trace.movement_type, "spare_issue");
    assert.equal(trace.source_id, id);
    assert.equal(trace.actor_id, i.owner);

    const resolve = () => f.asUser("select public.resolve_maintenance_breakdown($1) id", [id], i.owner);
    assert.deepEqual(await resolve(), [{ id }]);
    assert.deepEqual(await resolve(), [{ id }]);
    assert.equal((await f.one("select resolved_by_user_id from breakdown_logs where id=$1", [id])).resolved_by_user_id, i.owner);
    await f.asUser("select public.reverse_maintenance_spare_usage($1,$2)", [usage.id, "Part was recorded against the wrong repair"], i.owner);
    assert.equal(Number((await f.one("select current_stock from maintenance_spare_parts where id=$1", [spare])).current_stock), 3);
    const movements = await f.db.query(`select movement_type,quantity from stock_movements
      where source_id=$1 order by movement_type`, [id]);
    assert.deepEqual(movements.rows.map(row => [row.movement_type, Number(row.quantity)]), [["spare_issue", -1.5], ["spare_return", 1.5]]);
    const expense = await f.one("select id,maintenance_breakdown_id from expense_ledger where source_record_id=$1", [id]);
    assert.equal(expense.maintenance_breakdown_id, id);
    await assert.rejects(f.raw("update expense_ledger set maintenance_record_id=$2 where id=$1", [expense.id, id]), /approved and locked/i);
    await assert.rejects(f.raw(`insert into expense_ledger(company_id,expense_number,expense_category,maintenance_record_id)
      values($1,'FS5-UNPROVEN','maintenance_repairs',$2)`, [i.company, id]), /must match the (?:supported breakdown source|recorded breakdown)/i);
    await assert.rejects(f.raw(`insert into expense_ledger(company_id,expense_number,expense_category,source_table,source_record_id)
      values($1,'FS5-MISSING','maintenance_repairs','breakdown_logs',$2)`, [i.company, nid(99503)]), /fs_expense_breakdown_source_fk/i);
    await f.seed("update expense_ledger set maintenance_record_id=$2 where id=$1", [expense.id, id]);
    const clean = (await f.asUser("select public.get_fs_reference_health() rows", [], i.owner))[0].rows;
    assert.equal(clean.find(row => row.constraint === "fs_expense_breakdown_source_fk").validated, true);
    assert.equal(clean.find(row => row.constraint === "fs_expense_legacy_maintenance_fk").unresolved, 0);
    assert.equal(clean.some(row => row.constraint === "fs_unmapped_maintenance_reference"), false);
    await f.seed("update expense_ledger set maintenance_record_id=$2 where id=$1", [expense.id, nid(99503)]);
    const historical = (await f.asUser("select public.get_fs_reference_orphans('fs_unmapped_maintenance_reference',1) result", [], i.owner))[0].result;
    assert.equal(historical.total, 1);
    assert.equal(historical.rows[0].id, expense.id);

    const countRequest = nid(99504);
    const submitCount = (quantity, actor = i.owner, requestId = countRequest) => f.asUser(
      "select public.submit_maintenance_spare_count($1,$2,$3,$4) id",
      [requestId, spare, quantity, "Spare count signed after checking the shelf"], actor);
    const decideCount = (decision, actor = i.admin) => f.asUser("select public.decide_maintenance_spare_count($1,$2,$3) id",
      [countRequest, decision, "Checked the physical spare count and ledger"], actor);
    // A session has no direct write at all; a writer that does reach the table is still held to an approved count.
    await assert.rejects(f.asUser("update maintenance_spare_parts set current_stock=10 where id=$1", [spare], i.owner), /permission denied/i);
    await f.db.exec("savepoint typed_balance");
    await assert.rejects(f.db.query("update maintenance_spare_parts set current_stock=10 where id=$1", [spare]), /approve a physical spare count/i);
    await f.db.exec("rollback to savepoint typed_balance");
    await assert.rejects(submitCount(2.1253), /actual spare count/i);
    await assert.rejects(submitCount(2.25, i.sales), /permission denied/i);
    assert.deepEqual(await submitCount(2.25), [{ id: countRequest }]);
    assert.deepEqual(await submitCount(2.25), [{ id: countRequest }]);
    await assert.rejects(submitCount(1), /different evidence/i);
    await assert.rejects(submitCount(2.25, i.owner, nid(99505)), /review the pending count/i);
    await assert.rejects(decideCount("approved", i.owner), /second person/i);
    assert.deepEqual(await decideCount("approved"), [{ id: countRequest }]);
    assert.deepEqual(await decideCount("approved"), [{ id: countRequest }]);
    const posting = await f.one("select quantity,actor_id from stock_movements where source_id=$1 and movement_type='spare_count_adjustment'", [countRequest]);
    assert.equal(Number(posting.quantity), -0.75);
    assert.equal(posting.actor_id, i.admin);
    assert.equal(Number((await f.one("select current_stock from maintenance_spare_parts where id=$1", [spare])).current_stock), 2.25);
    await assert.rejects(f.raw("delete from maintenance_spare_counts where id=$1", [countRequest]), /append-only/i);
  } finally {
    await f.db.close();
  }
});
