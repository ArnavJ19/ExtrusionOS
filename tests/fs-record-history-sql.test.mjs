import assert from "node:assert/strict";
import test from "node:test";
import { createBatch4Fixture, ids as i, istDay } from "../scripts/lib/fs-batch4-fixture.mjs";

test("heat and purchase order history read the existing audit changes within the source record's scope", async () => {
  const f = await createBatch4Fixture();
  try {
    await f.start();
    const history = async (type, id, actor) =>
      (await f.asUser("select public.get_record_history($1,$2,1) receipt", [type, id], actor))[0].receipt;

    const heat = f.next();
    await f.raw(`insert into public.foundry_batches(id,company_id,furnace_number,production_date,alloy,temper,billet_length_mm,
      billet_diameter_mm,billet_diameter_inch,billet_count,status,charge_basis)
      values($1,$2,'F1',private.ist_today(),'6063','T5',1000,101.6,4,2,'planned','weighed')`, [heat, i.company]);
    const firstHeatEvent = (await history("foundry_batches", heat, i.owner)).rows[0];
    assert.ok(firstHeatEvent.changes.some(change => change.field === "status" && change.new_value === "planned"));
    assert.deepEqual((await history("foundry_batches", heat, i.foreign)).rows, []);

    const order = await f.call("purchase_lifecycle_command", "order.create", {
      idempotency_key: f.next(), vendor_id: i.vendor, order_date: istDay(0),
      expected_freight_amount: 0, expected_discount_amount: 0,
      lines: [{ description: "6063 billet", specification: "6063 T5, four inch", unit: "kg", quantity: 100, rate: 50, gst_percent: 18 }],
    }, i.accounts);
    assert.equal(order.kind, "order_created");
    const finance = await history("purchase_orders", order.id, i.accounts);
    assert.ok(finance.rows.some(row => row.actor_role === "accounts" &&
      row.changes.some(change => change.field === "status" && change.old_value === null && change.new_value === "draft")));
    assert.ok((await history("purchase_order", order.id, i.owner)).rows.length > 0);
    for (const actor of [i.sales, i.foreign]) {
      assert.deepEqual((await history("purchase_orders", order.id, actor)).rows, []);
      assert.deepEqual(await f.asUser("select id from public.record_history_events where entity_id=$1", [order.id], actor), []);
    }
    const denied = error => error.code === "42501";
    await assert.rejects(() => f.asUser("select id from public.purchase_orders where id=$1", [order.id], i.accounts), denied);
    assert.deepEqual((await history("purchase_orders", f.next(), i.owner)).rows, []);
  } finally {
    await f.rollback();
    await f.close();
  }
});

test("packaging history attributes stock and receipt changes and protects financial fields", async () => {
  const f = await createBatch4Fixture();
  try {
    await f.start();
    const material = f.next(), receipt = f.next();
    // Packaging changes go through commands that run as the database owner with the person's identity (FS-89).
    const command = async (sql, params, actor) => {
      await f.db.query("select set_config('request.jwt.claim.sub',$1,false)", [actor]);
      await f.db.exec("savepoint packaging_command");
      try { return (await f.db.query(sql, params)).rows; }
      catch (error) { await f.db.exec("rollback to savepoint packaging_command"); throw error; }
      finally { await f.db.query("select set_config('request.jwt.claim.sub','',false)"); }
    };
    const history = async (type, id, actor) =>
      (await f.asUser("select public.get_record_history($1,$2,1) receipt", [type, id], actor))[0].receipt.rows;
    const changesIn = (rows, field) => rows.flatMap(row => row.changes.filter(change => change.field === field));

    await command(`insert into public.packaging_materials
      (id,company_id,material_code,material_name,material_type,consumption_rate,location,reorder_level)
      values($1,$2,'PKG-HISTORY','Packing film','stretch_film',1,'Rack A',10)`, [material, i.company], i.dispatchUser);
    await command(`update public.packaging_materials set location='Rack B', consumption_rate=1.25, reorder_level=12
      where id=$1`, [material], i.dispatchUser);
    const materialRows = await history("packaging_material", material, i.dispatchUser);
    const materialUpdate = materialRows.find(row => row.action_type === "update_packaging_materials");
    assert.equal(materialUpdate?.actor_role, "dispatch");
    assert.ok(materialUpdate.actor_name);
    assert.deepEqual(materialUpdate.changes, [
      { field: "consumption_rate", old_value: 1, new_value: 1.25 },
      { field: "location", old_value: "Rack A", new_value: "Rack B" },
      { field: "reorder_level", old_value: 10, new_value: 12 },
    ]);
    await command("update public.packaging_materials set location=location where id=$1", [material], i.dispatchUser);
    assert.deepEqual(await history("packaging_materials", material, i.dispatchUser), materialRows);

    await command(`insert into public.packaging_material_purchases
      (id,company_id,purchase_number,material_id,vendor_id,quantity,rate,base_amount,tax_amount,freight_amount,discount_amount,total_amount,invoice_number,notes)
      values($1,$2,'PKP-HISTORY',$3,$4,4,25,100,18,5,2,121,'SUP-ORIGINAL','Internal receipt note')`,
    [receipt, i.company, material, i.vendor], i.owner);
    const correctReceipt = () => command(`update public.packaging_material_purchases
      set invoice_number='SUP-CORRECTED', rate=30, base_amount=120, tax_amount=21.6, freight_amount=6, discount_amount=1, total_amount=146.6
      where id=$1`, [receipt], i.owner);
    const receiptAtPosting = await history("packaging_purchase", receipt, i.owner);
    assert.deepEqual(receiptAtPosting.map(row => row.action_type), ["insert_packaging_material_purchases"]);
    await assert.rejects(correctReceipt, /approved and locked/);
    assert.deepEqual(await history("packaging_purchase", receipt, i.owner), receiptAtPosting);
    const [{ expense_ledger_id: expense }] = await f.asUser(
      "select expense_ledger_id from public.packaging_material_purchases where id=$1", [receipt], i.owner,
    );
    assert.ok(expense);
    await f.asUser("select public.transition_expense_approval($1,'reopen','Correct the supplier invoice reference and rate')", [expense], i.owner);
    await correctReceipt();

    const ownerRows = await history("packaging_purchase", receipt, i.owner);
    const ownerUpdate = ownerRows.find(row => row.changes.some(change =>
      change.field === "invoice_number" && change.new_value === "SUP-CORRECTED"));
    assert.equal(ownerUpdate?.actor_role, "owner");
    assert.deepEqual(changesIn([ownerUpdate], "rate"), [{ field: "rate", old_value: 25, new_value: 30 }]);
    assert.deepEqual(changesIn([ownerUpdate], "total_amount"), [{ field: "total_amount", old_value: 121, new_value: 146.6 }]);
    assert.deepEqual(changesIn(ownerRows, "notes"), []);
    const dispatchRows = await history("packaging_material_purchases", receipt, i.dispatchUser);
    assert.deepEqual(changesIn(dispatchRows, "invoice_number").find(change => change.old_value === "SUP-ORIGINAL"), {
      field: "invoice_number", old_value: "SUP-ORIGINAL", new_value: "SUP-CORRECTED",
    });
    assert.equal(changesIn(dispatchRows, "quantity")[0].new_value, 4);
    for (const field of ["rate", "base_amount", "tax_amount", "freight_amount", "total_amount", "discount_amount", "notes"]) {
      assert.deepEqual(changesIn(dispatchRows, field), []);
    }
    assert.ok(changesIn(await history("packaging_materials", material, i.dispatchUser), "current_stock")
      .some(change => change.old_value === 0 && change.new_value === 4));
    assert.deepEqual(await f.asUser(`select field from public.record_history_fields
      where event_id=$1 and confidential`, [ownerUpdate.id], i.dispatchUser), []);

    const auditControl = f.next(), auditorRole = f.next();
    await f.raw(`insert into public.roles(id,company_id,role_key,name)
      values($1,$2,'packaging_audit_fixture','General audit reader')`, [auditorRole, i.company]);
    await f.raw("insert into public.role_permissions(role_id,permission_key) values($1,'view_audit_logs')", [auditorRole]);
    await f.raw("insert into public.user_roles(company_id,user_id,role_id) values($1,$2,$3)", [i.company, i.viewer, auditorRole]);
    await f.raw(`insert into public.audit_logs_enterprise (id,company_id,action_type,module_name,entity_type,entity_id)
      values($1,$2,'audit_control','vendors','vendors',$3)`, [auditControl, i.company, i.vendor]);
    assert.deepEqual(await f.asUser(`select id from public.audit_logs_enterprise where id in ($1,$2)
      order by id`, [auditControl, ownerUpdate.id], i.viewer), [{ id: auditControl }]);
    const [{ rate }] = await f.asUser(`select new_value->>'rate' rate from public.audit_logs_enterprise
      where id=$1`, [ownerUpdate.id], i.owner);
    assert.equal(Number(rate), 30);

    for (const actor of [i.sales, i.foreign]) {
      assert.deepEqual(await history("packaging_materials", material, actor), []);
      assert.deepEqual(await history("packaging_material_purchases", receipt, actor), []);
      assert.deepEqual(await f.asUser("select id from public.record_history_events where entity_id in ($1,$2)", [material, receipt], actor), []);
    }
  } finally {
    await f.rollback();
    await f.close();
  }
});
