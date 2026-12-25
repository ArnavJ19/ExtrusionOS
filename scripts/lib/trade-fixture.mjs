import { createPhase4Fixture, ids as baseIds } from "./fs-phase4-fixture.mjs";

// Dealer inventory system fixture: the full migration chain and the synthetic company, plus one dealer ("Om Udyog") with
// three sites and one dealer login per role. Every write goes through public.trade_command as that person, and every
// deferred ledger check is forced after each command. Synthetic data only.
export const ids = baseIds;
export const GSTIN = "07AAACO1234F1ZY", GSTIN_RJ = "08AABCS1234K1ZG";

export async function createTradeFixture() {
  const f = await createPhase4Fixture();
  const people = {};
  async function settle() { await f.db.exec("set constraints all immediate"); await f.db.exec("set constraints all deferred"); }
  /** Runs a command as a person; `key` repeats a request on purpose. */
  async function cmd(command, payload = {}, actor = ids.owner, key = f.nextId()) {
    const rows = await f.asUser("select public.trade_command($1,$2::jsonb) r", [command, JSON.stringify({ ...payload, request_id: key })], actor);
    await settle();
    return rows[0].r;
  }
  const read = async (view, params = {}, actor = ids.owner) => (await f.asUser("select public.trade_read($1,$2::jsonb) r", [view, JSON.stringify(params)], actor))[0].r;
  const one = async (sql, params = []) => (await f.db.query(sql, params)).rows[0];
  const all = async (sql, params = []) => (await f.db.query(sql, params)).rows;
  /** Every checklist item of an operation, ticked. */
  const sop = async op => Object.fromEntries((await one("select checklist from trade_sop_rules where op_key=$1", [op])).checklist.map(x => [x.k, true]));

  async function person(name, role = "viewer", dealer = null) {
    const id = f.nextId();
    await f.seed("insert into auth.users(id,email) values($1,$2)", [id, `${name}@trade.invalid`]);
    await f.seed("insert into app_users(id,company_id,full_name,email,role,is_active,dealer_id) values($1,$2,$3,$4,$5,true,$6)", [id, ids.company, `Trade ${name}`, `${name}@trade.invalid`, role, dealer]);
    people[name] = id;
    return id;
  }

  /** Business details, one bank account and the confirmation: what every dealer completes before any work. */
  async function onboard(unit, { gstin = GSTIN, name = "Synthetic Dealer", state = gstin.slice(0, 2), more = {} } = {}, actor = ids.owner) {
    await cmd("onboarding.business", { unit_id: unit, legal_name: name, business_type: "proprietorship", gst_registered: true, gstin, state_code: state, contact_person: "Test Owner", phone: "9810000001", email: "owner@dealer.invalid", address: "Plot 1, Test Market", city: "Testpur", pincode: "110001", ...more }, actor);
    await cmd("bank.save", { unit_id: unit, account_name: name, bank_name: "Test Bank", account_no: "000111222333", ifsc: "TEST0000001", account_type: "current" }, actor);
    return cmd("onboarding.complete", { unit_id: unit, confirmed: true }, actor);
  }

  /** The unit as the owner would set it up. Called inside a test transaction. */
  async function setup({ relation = "same_entity" } = {}) {
    const { id: unit, dealer_id: dealer } = await cmd("dealer.create", { code: "OU", name: "Om Udyog", entity_relation: relation });
    await cmd("entity.save", { legal_name: "Om Udyog (synthetic)", gstin: GSTIN, state_code: "07", address: "Plot 1, Test Market, Delhi", bank_details: "Test bank 000", terms: "Goods once sold are returned as per policy" });
    const site = async (code, name, more) => (await cmd("site.save", { code, name, ...more })).id;
    const ou = await site("OU", "Om Udyog counter", { kind: "counter", can_sell: true });
    const mnd = await site("MND", "Mundka warehouse", { kind: "warehouse", can_sell: true, can_return_to_factory: true });
    const pgj = await site("PGJ", "Paharganj store", { kind: "warehouse" });
    await onboard(unit, { name: "Om Udyog (synthetic)", more: { address: "Plot 1, Test Market, Delhi", city: "Delhi", terms: "Goods once sold are returned as per policy" } });
    const vendor = (await cmd("vendor.save", { name: "Shree Nitriding Works", phone: "9810000044", city: "Delhi" })).id;
    await cmd("settings.save", { settings: { kerf_mm: 3, remnant_min_mm: { default: 500 }, discount_limits: { sales_manager: 10, counter_sales: 2 }, reservation_hours: 48, ai_enabled: true } });
    for (const [name, role, where] of [["keeper", "storekeeper", ou], ["supervisor", "store_supervisor", ou], ["warehouse", "warehouse_manager", null], ["stock", "inventory_manager", null], ["counter", "counter_sales", ou], ["seller", "sales_executive", null],
      ["salesboss", "sales_manager", null], ["buyer", "procurement_executive", null], ["buyboss", "procurement_manager", null], ["money", "finance_manager", null], ["auditor", "auditor", null], ["mundka", "store_supervisor", mnd], ["outsider", null, null]]) {
      const id = role ? await person(name, "dealer_staff", dealer) : await person(name);   // the dealer's own people; "outsider" is Omalco staff without a role
      if (role) await cmd("staff.assign", { user_id: id, role, site_id: where });
    }
    await f.seed("update aluminium_profiles set billet_diameter_required_inch=7, hsn_code='7604' where id=$1", [ids.profile2]);
    // OM-2045: 0.95 kg/m; a 5 m piece weighs 4.75 kg in theory.
    const track = (await cmd("product.save", { profile_id: ids.profile2, hsn_code: "7604", gst_percent: 18, finish: "Mill", standard_lengths_mm: [5000], pieces_per_bundle: 20, reorder_level: 100, lead_time_days: 5 })).id;
    const lock = (await cmd("product.save", { kind: "accessory", sku: "LOCK-1", name: "Sliding window lock", uom: "piece", hsn_code: "8301", gst_percent: 18, reorder_level: 10 })).id;
    const customer = (await cmd("customer.save", { name: "Raman Fabricators", phone: "9810000001", state_code: "07" }, people.counter)).id;
    const customerUp = (await cmd("customer.save", { name: "Noida Windows", phone: "9810000002", state_code: "09" }, people.counter)).id;
    await cmd("price.save", { label: "Track retail", product_id: track, basis: "kg", rate: 300, min_rate: 280 }, people.salesboss);
    await cmd("price.save", { label: "Lock", product_id: lock, basis: "unit", rate: 50 }, people.salesboss);
    return { unit, dealer, vendor, ou, mnd, pgj, track, lock, customer, customerUp };
  }

  /** Material received from a supplier, verified and posted. Returns the lots. */
  async function receive(s, { product = s.track, site = s.ou, bundles = [{ qty: 20, kg: 95 }], length = 5000, rate = 250, invoice = `INV-${f.nextId().slice(-6)}` } = {}) {
    const r = await cmd("receipt.create", { unit_id: s.unit, site_id: site, source_kind: "purchase", vendor_id: s.vendor, invoice_ref: invoice, lines: [{ product_id: product, length_mm: length, qty: bundles.reduce((n, b) => n + b.qty, 0), rate }] });
    const line = (await read("doc.get", { id: r.id })).lines[0].id;
    await cmd("receipt.verify", { id: r.id, line_id: line, bundles, length_mm: length }, people.warehouse);
    const done = await cmd("receipt.submit", { id: r.id, sop: await sop("material_receiving") }, people.warehouse);
    return { id: r.id, ...done };
  }
  // Omalco's side: finished stock, packing and the gate, through the same functions its Dispatch screens call.
  /** A finished, released Omalco bundle: `pieces` x 5 m of OM-2045. */
  async function finished(number, pieces = 20, kg = pieces * 4.8) {
    const id = f.nextId(), branch = f.nextId(), loc = f.nextId();
    await f.seed("insert into branches(id,company_id,branch_name,branch_type,is_active) values($1,$2,$3,'factory',true)", [branch, ids.company, `Plant ${number}`]);
    await f.seed("insert into inventory_locations(id,company_id,branch_id,location_code,location_name,location_type,is_active) values($1,$2,$3,$4,$5,'factory',true)", [loc, ids.company, branch, `PL-${number}`, `Plant rack ${number}`]);
    await f.raw(`insert into profile_stock_batches(id,company_id,profile_id,finish,length_m,piece_length_m,quantity_pieces,total_weight_kg,bundle_number,status,qc_status,branch_id,origin_type,inventory_location_id,stock_location_id,alloy,temper)
      values($1,$2,$3,'mill_finish',$4,5,$5,$6,$7,'available','released',$8,'opening_balance',$9,$9,'6063','T5')`, [id, ids.company, ids.profile2, pieces * 5, pieces, kg, number, branch, loc]);
    return id;
  }
  /** Omalco packs what is reserved for an order, in its normal Dispatch. It is saved as pending. */
  async function pack(order, more = {}) {
    const res = await all("select r.*, b.bundle_number from profile_stock_reservations r join profile_stock_batches b on b.id=r.profile_stock_batch_id where r.order_id=$1 and r.status='active' order by b.bundle_number", [order]);
    const items = res.map(r => ({ source_kind: "reservation", source_line_id: r.id, source_record_id: order, reservation_id: r.id, profile_stock_batch_id: r.profile_stock_batch_id, profile_id: r.profile_id, bundle_number: r.bundle_number, number_of_pieces:Number(r.reserved_pieces), net_length_m:Number(r.reserved_length_m), gross_weight_kg:Number(r.reserved_weight_kg) + 1, tare_weight_kg: 1 }));
    const kg = Math.round(res.reduce((t, r) => t +Number(r.reserved_weight_kg), 0) * 1000) / 1000;
    const [{ id }] = await f.asUser("select public.save_ready_dispatch_atomic(null,$1,$2) id", [{ order_id: order, dispatch_date: new Date().toISOString().slice(0, 10), total_weight_kg: kg, total_tare_weight_kg: items.length, vehicle_number: "DL01AB1234", driver_name: "Mahesh", driver_phone: "9810000099", transporter_name: "Test Roadways", lr_number: "LR-77", eway_bill_number: "", remarks: "INTERNAL margin note", ...more }, items], ids.owner);
    await settle(); return id;
  }
  /** Omalco's gate: every bundle is scanned onto the vehicle and the weighbridge agrees before it may leave. */
  async function gate(id) {
    for (const b of await all("select bundle_number from packing_list_items where dispatch_id=$1", [id])) await f.asUser("select public.scan_dispatch_bundle($1,$2)", [id, b.bundle_number], ids.owner);
    if (!(await one("select 1 x from private.fs_metal_tolerance_revisions where company_id=$1 and stage='dispatch'", [ids.company]))) await f.asUser("select public.approve_metal_tolerance($1,'dispatch',2,0,'Synthetic approved loading tolerance')", [f.nextId()], ids.owner);
    const w = f.nextId(), gross = f.nextId(), tare = f.nextId(), kg =Number((await one("select sum(gross_weight_kg) kg from packing_list_items where dispatch_id=$1", [id])).kg);
    await f.seed(`insert into weighing_sessions(id,company_id,session_number,vehicle_registration,movement_kind,dispatch_id,instrument_ref,calibration_valid_until,tolerance_kg,opened_by,status,gross_reading_id,tare_reading_id,net_kg,expected_kg,difference_kg,finalized_at,finalized_by)
      values($1,$2,$3,'DL01AB1234','dispatch',$4,'WB test',current_date+30,2,$5,'finalized',$6,$7,$8,$8,0,now(),$5)`, [w, ids.company, `WB-${w.slice(-6)}`, id, ids.owner, gross, tare, kg]);
  }
  const move = async (id, to) => { if (to === "dispatched") await gate(id); await f.asUser("select public.transition_dispatch_delivery_atomic($1,$2,null,null)", [id, to], ids.owner); await settle(); };
  const lot = id => one("select * from trade_lots where id=$1", [id]);
  /** Prices a sale as the counter sees it, then posts exactly that. */
  async function sell(s, body, actor = people.counter, key) {
    const payload = { unit_id: s.unit, site_id: s.ou, ...body };
    const preview = await read1("sale.preview", payload, actor);
    return cmd("sale.post", { ...payload, fingerprint: preview.fingerprint, sop: await sop("counter_sale") }, actor, key);
  }
  const read1 = (command, payload, actor) => cmd(command, payload, actor);
  const integrity = async unit => (await read("report", { key: "integrity", ...(unit ? { unit_id: unit } : {}) })).rows;
  return { ...f, person, people, cmd, read, one, all, sop, setup, receive, lot, sell, integrity, settle, finished, pack, move, onboard };
}
