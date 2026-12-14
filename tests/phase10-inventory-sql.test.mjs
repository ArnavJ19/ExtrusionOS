import assert from "node:assert/strict";
import test from "node:test";
import { createPhase4Fixture, ids } from "../scripts/lib/fs-phase4-fixture.mjs";

// Phase 10 (migration 20261215400000): stock-state register, by-site position, measured vs theoretical kg, integrity
// scan, the commit-time negative-stock guard, retail counter sites and the factory -> retail -> split -> sale -> invoice
// trace, all through public.inventory_authority_command. Synthetic data only.
let f;
test.before(async () => { f = await createPhase4Fixture(); });
test.after(async () => { await f?.close(); });
test.beforeEach(async () => { await f.start(); });
test.afterEach(async () => { await f.rollback(); });

const cmd = async (command, payload, actor) => (await f.asUser("select public.inventory_authority_command($1,$2::jsonb) r", [command, JSON.stringify(payload ?? {})], actor))[0].r;
const site = async (name, type = "factory") => {
  const id = f.nextId();
  await f.seed("insert into branches(id,company_id,branch_name,branch_type,is_active) values($1,$2,$3,$4,true)", [id, ids.company, name, type]);
  return id;
};
// profile2 is 0.95 kg/m: a bundle of `pieces` x 6 m weighs 5.7 kg a piece in theory.
const bundle = async ({ number, branch, pieces = 10, kg = pieces * 5.7, status = "available", qc = "released" }) => {
  const id = f.nextId();
  await f.seed(`insert into profile_stock_batches(id,company_id,profile_id,finish,length_m,piece_length_m,quantity_pieces,total_weight_kg,bundle_number,status,qc_status,branch_id,origin_type)
    values($1,$2,$3,'mill',$4,6,$5,$6,$7,$8,$9,$10,'opening_balance')`, [id, ids.company, ids.profile2, pieces * 6, pieces, kg, number, status, qc, branch]);
  return id;
};
const states = (register) => Object.fromEntries(register.states.map((s) => [s.state, s]));

test("P10 register names all 17 stock states and places bundles by state; reads are staff-only, designation owner/admin only", async () => {
  const factory = await site("Main plant");
  const free = await bundle({ number: "P10-AV", branch: factory });
  const held = await bundle({ number: "P10-QH", branch: factory, qc: "on_hold" });
  await bundle({ number: "P10-TR", branch: factory, status: "in_transit" });
  await f.seed("insert into profile_stock_reservations(company_id,profile_stock_batch_id,profile_id,order_id,reserved_weight_kg,reserved_pieces,status) values($1,$2,$3,$4,11.4,2,'active')",
    [ids.company, free, ids.profile2, ids.order]);

  const register = await cmd("register", {}, ids.viewer);
  assert.equal(register.states.length, 17);
  assert.deepEqual(register.states.map((s) => s.state), ["raw_material", "scrap", "billets", "reserved", "available", "quality_held", "wip", "finished_goods",
    "packaging", "consumables", "spare_parts", "vendor_custody", "customer_owned", "dealer", "retail", "in_transit", "remnants"]);
  const s = states(register);
  assert.ok(s.reserved.count >= 1 && s.quality_held.count >= 1 && s.in_transit.count >= 1);
  assert.equal(s.wip.ledger_backed, false);
  assert.ok(Number(s.finished_goods.kg) >= Number(s.reserved.kg) + Number(s.quality_held.kg) + Number(s.in_transit.kg));

  const list = await cmd("bundles", { state: "quality_held", search: "P10-" }, ids.sales);
  assert.deepEqual(list.rows.map((r) => r.id), [held]);
  assert.equal(list.rows[0].site_name, "Main plant");
  await assert.rejects(cmd("bundles", { state: "imaginary" }, ids.sales), { code: "22023" });
  await assert.rejects(cmd("retail.designate", { site_id: factory, label: "Counter" }, ids.accounts), { code: "42501" });
  await assert.rejects(cmd("register", {}, ids.dealer), { code: "42501" });
  await assert.rejects(cmd("bundles", { site_id: factory }, ids.foreign), { code: "42501" }, "another company's site is refused");
  assert.equal((await cmd("bundles", { search: "P10-" }, ids.foreign)).total, 0, "another company sees none of these bundles");
  await assert.rejects(cmd("bundles", { site_id: f.nextId() }, ids.owner), { code: "42501" });
});

test("P10 measured and theoretical kg are kept apart; a bundle outside the profile tolerance is flagged, not corrected", async () => {
  const factory = await site("Weigh plant");
  const heavy = await bundle({ number: "P10-HV", branch: factory, pieces: 10, kg: 70 });
  await bundle({ number: "P10-OK", branch: factory, pieces: 10, kg: 57.5 });
  const rows = (await cmd("bundles", { search: "P10-" }, ids.inventory)).rows;
  const h = rows.find((r) => r.id === heavy);
  assert.equal(Number(h.measured_kg), 70); assert.equal(Number(h.theoretical_kg), 57);
  assert.equal(Number(h.variance_percent), 22.81); assert.equal(Number(h.tolerance_percent), 5);
  const flagged = await cmd("bundles", { state: "variance", search: "P10-" }, ids.inventory);
  assert.deepEqual(flagged.rows.map((r) => r.id), [heavy]);
  const integrity = await cmd("integrity", { code: "weight_variance" }, ids.inventory);
  assert.ok(integrity.rows.some((r) => r.record_id === heavy && r.severity === "review"));
  const { rows: [after] } = await f.db.query("select total_weight_kg from profile_stock_batches where id=$1", [heavy]);
  assert.equal(Number(after.total_weight_kg), 70, "the scan never rewrites the measured weight");
});

test("P10 integrity scan reports over-allocation and stale in-transit transfers", async () => {
  const factory = await site("Alloc plant"); const depot = await site("City depot", "depot");
  const b = await bundle({ number: "P10-OA", branch: factory, pieces: 4 });
  await f.seed("insert into profile_stock_reservations(company_id,profile_stock_batch_id,profile_id,order_id,reserved_weight_kg,reserved_pieces,status) values($1,$2,$3,$4,30,5,'active')",
    [ids.company, b, ids.profile2, ids.order]);
  const loc = f.nextId();
  await f.seed("insert into inventory_locations(id,company_id,branch_id,location_code,location_name,location_type,is_active) values($1,$2,$3,'DEP-1','City depot','branch',true)", [loc, ids.company, depot]);
  const transfer = f.nextId();
  await f.seed(`insert into stock_transfers(id,company_id,transfer_number,to_location_id,destination,planned_date,requested_by,status,issued_at,from_branch_id,to_branch_id)
    values($1,$2,'TR-P10-STALE',$3,'City depot',current_date-10,$4,'in_transit',now()-interval '9 days',$5,$6)`, [transfer, ids.company, loc, ids.owner, factory, depot]);
  const scan = await cmd("integrity", {}, ids.viewer);
  assert.ok(scan.counts.over_allocated >= 1 && scan.counts.stale_in_transit >= 1);
  const over = (await cmd("integrity", { code: "over_allocated" }, ids.viewer)).rows.find((r) => r.record_id === b);
  assert.equal(Number(over.detail.reserved_kg), 30); assert.equal(over.severity, "critical");
  await assert.rejects(cmd("integrity", { code: "made_up" }, ids.viewer), { code: "22023" });
});

test("P10 the ledger refuses, at commit, an outflow that would take an account negative", async () => {
  const item = f.nextId(), account = f.nextId();
  await f.seed("insert into inventory_items(id,company_id,item_code,item_name,item_category,unit,current_stock) values($1,$2,'P10-PK','Stretch film','packing_material','kg',10)", [item, ids.company]);
  await f.seed("insert into stock_ledger_accounts(id,company_id,inventory_item_id,unit,observed_opening_quantity,opening_basis,material_kind) values($1,$2,$3,'kg',10,'observed_projection','inventory_item')",
    [account, ids.company, item]);
  const move = (qty) => f.db.query(`insert into stock_movements(company_id,account_id,quantity,unit,movement_type,occurred_on,recorded_at,source_type,source_id,actor_id,owner_type)
    values($1,$2,$3,'kg','issue',current_date,clock_timestamp(),'p10_test',gen_random_uuid(),$4,'company')`, [ids.company, account, qty, ids.owner]);
  await f.db.exec("savepoint p10_ok"); await f.db.exec("set constraints zz_p10_ledger_nonnegative immediate");
  await move(-6);
  await f.db.exec("release savepoint p10_ok");
  await f.db.exec("savepoint p10_neg");
  await assert.rejects(move(-6), (e) => e.code === "23514" && /negative/.test(e.message));
  await f.db.exec("rollback to savepoint p10_neg");
  await f.db.exec("set constraints zz_p10_ledger_nonnegative deferred");
});

test("P10 retail chain: factory bundle -> transfer -> retail receipt -> split into pieces -> counter sale -> invoice, with a kg balance", async () => {
  const factory = await site("Extrusion plant"); const shop = await site("Om Udyog counter", "sales_office");
  await assert.rejects(cmd("retail.designate", { site_id: shop, label: "x" }, ids.admin), { code: "22023" });
  await cmd("retail.designate", { site_id: shop, label: "Om Udyog retail counter", note: "Walk-in and fabricator sales" }, ids.admin);
  await assert.rejects(cmd("retail.designate", { site_id: shop, label: "Duplicate" }, ids.owner), { code: "23505" });

  const root = await bundle({ number: "P10-ROOT", branch: shop, pieces: 10, kg: 57 });
  const loc = f.nextId(), transfer = f.nextId();
  await f.seed("insert into inventory_locations(id,company_id,branch_id,location_code,location_name,location_type,is_active) values($1,$2,$3,'OMU-1','Om Udyog','branch',true)", [loc, ids.company, shop]);
  await f.seed(`insert into stock_transfers(id,company_id,transfer_number,to_location_id,destination,planned_date,requested_by,status,issued_at,closed_at,from_branch_id,to_branch_id,movement_document_type,movement_document_ref)
    values($1,$2,'TR-P10-01',$3,'Om Udyog',current_date,$4,'received',now()-interval '2 days',now()-interval '1 day',$5,$6,'delivery_challan','DC-77')`, [transfer, ids.company, loc, ids.owner, factory, shop]);
  await f.seed(`insert into stock_transfer_lines(company_id,transfer_id,batch_id,bundle_label,profile_id,pieces,weight_kg,state,resolved_at) values($1,$2,$3,'P10-ROOT',$4,10,57,'received',now()-interval '1 day')`,
    [ids.company, transfer, root, ids.profile2]);

  // Split at the counter: one single piece and a bundle of nine, 0.2 kg lost to the saw.
  const tx = f.nextId(); const piece = await bundle({ number: "P10-ROOT-P1", branch: shop, pieces: 1, kg: 5.7, status: "dispatched" });
  const rest = await bundle({ number: "P10-ROOT-R9", branch: shop, pieces: 9, kg: 51.1 });
  await f.seed("update profile_stock_batches set status='transformed' where id=$1", [root]);
  await f.seed("insert into bundle_transformations(id,company_id,kind,status,input_kg,output_kg,variance_kg,variance_reason,recorded_by) values($1,$2,'split','completed',57,56.8,-0.2,'Saw kerf on the piece cut',$3)",
    [tx, ids.company, ids.inventory]);
  for (const [dir, b, n, p, kg] of [["input", root, "P10-ROOT", 10, 57], ["output", piece, "P10-ROOT-P1", 1, 5.7], ["output", rest, "P10-ROOT-R9", 9, 51.1]]) {
    await f.seed("insert into bundle_transformation_lines(company_id,transformation_id,direction,stock_batch_id,bundle_number,pieces,kg) values($1,$2,$3,$4,$5,$6,$7)", [ids.company, tx, dir, b, n, p, kg]);
  }
  for (const [b, kg] of [[piece, 5.7], [rest, 51.1]]) {
    await f.seed("insert into material_lineage_links(company_id,from_type,from_id,to_type,to_id,relation,quantity_kg,basis,transformation_id,evidence,recorded_by) values($1,'stock_batch',$2,'stock_batch',$3,'split_into',$4,'transformation',$5,'Split at the counter',$6)",
      [ids.company, root, b, kg, tx, ids.inventory]);
  }
  await f.seed(`insert into counter_sales(company_id,request_id,request_payload,priced_stock,stock_batch_id,order_id,dispatch_id,invoice_id,gate_exit_id,posted_by)
    values($1,gen_random_uuid(),'{}',$2::jsonb,$3,$4,gen_random_uuid(),$5,gen_random_uuid(),$6)`,
    [ids.company, JSON.stringify({ bundle: "P10-ROOT-P1", kg: 5.7, pieces: 1 }), piece, ids.order, ids.invoice, ids.sales]);

  const trace = await cmd("retail.trace", { stock_batch_id: root }, ids.accounts);
  assert.equal(trace.transfers.length, 1); assert.equal(trace.transfers[0].to_retail, true); assert.equal(trace.transfers[0].document, "delivery_challan DC-77");
  assert.equal(trace.transformations.length, 1); assert.equal(trace.bundles.length, 3);
  assert.ok(trace.bundles.find((b) => b.id === piece).single_piece);
  assert.equal(trace.sales.length, 1); assert.equal(trace.sales[0].invoice_number, (await f.db.query("select invoice_number from invoices where id=$1", [ids.invoice])).rows[0].invoice_number); assert.equal(Number(trace.sales[0].grand_total), 1000);
  assert.equal(Number(trace.balance.started_kg), 57); assert.equal(Number(trace.balance.sold_at_counter_kg), 5.7);
  assert.equal(Number(trace.balance.on_hand_kg), 51.1); assert.equal(Number(trace.balance.unexplained_kg), 0);
  assert.equal(Number(trace.financial.invoiced), 1000);

  const salesView = await cmd("retail.trace", { stock_batch_id: root }, ids.sales);
  assert.equal(salesView.financial, undefined); assert.equal(salesView.sales[0].grand_total, undefined, "invoice amounts only for owner, admin and accounts");

  // 1.5 kg goes missing from the nine-piece bundle without a record: the balance shows it.
  await f.seed("update profile_stock_batches set total_weight_kg=49.6 where id=$1", [rest]);
  assert.equal(Number((await cmd("retail.trace", { stock_batch_id: root }, ids.inventory)).balance.unexplained_kg), 1.5);

  const rec = await cmd("retail.reconciliation", { site_id: shop }, ids.inventory);
  assert.equal(rec.total, 1); assert.equal(rec.rows[0].bundle_id, root); assert.equal(rec.rows[0].site, "Om Udyog retail counter");
  assert.equal(Number(rec.rows[0].trace.balance.unexplained_kg), 1.5);
  const sites = await cmd("retail.sites", {}, ids.owner);
  const s = sites.sites.find((x) => x.site_id === shop);
  assert.equal(s.on_hand.bundles, 1); assert.equal(s.sold_30d.sales, 1); assert.equal(Number(s.sold_30d.invoiced), 1000);
  assert.equal((await cmd("retail.sites", {}, ids.sales)).candidates.length, 0);
  const matrix = (await cmd("sites", {}, ids.viewer)).sites.find((x) => x.site_id === shop);
  assert.equal(matrix.retail, true); assert.equal(matrix.states.retail.count, 1);

  await assert.rejects(cmd("retail.remove", { site_id: shop, reason: "no" }, ids.owner), { code: "22023" });
  await cmd("retail.remove", { site_id: shop, reason: "Counter moved to the depot" }, ids.owner);
  const { rows: [audit] } = await f.db.query("select count(*)::int n from audit_logs where entity_id=$1 and action like 'inventory_retail_site.%'", [shop]);
  assert.equal(audit.n, 2);
});
