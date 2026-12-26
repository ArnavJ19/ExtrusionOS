// FS-08, FS-109 and FS-58: closing the stock changeover, resolving old billet lots, and borrowing customer metal.
import assert from "node:assert/strict";
import test from "node:test";
import { replayMigrationChain } from "../scripts/lib/migration-chain-replay.mjs";

const id = n => `fe000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [A, B] = [id(1), id(2)];
const [owner, admin, stores, sales, outside] = [10, 11, 12, 13, 14].map(id);
const [lender, borrower, lenderOrder, borrowerOrder, borrowerJob, lenderJob, receipt, profile] = [20, 21, 22, 23, 24, 25, 26, 27].map(id);

test("stock authority and customer metal", { timeout: 300_000 }, async t => {
  const { db, failures } = await replayMigrationChain();
  assert.deepEqual(failures, []);
  const rows = async (sql, params) => (await db.query(sql, params)).rows;
  const one = async (sql, params) => (await rows(sql, params))[0];
  const seed = async (sql, params) => {
    await db.exec("reset role; set session_replication_role = replica");
    try { return await db.query(sql, params); } finally { await db.exec("set session_replication_role = origin"); }
  };
  const as = async user => {
    await db.exec("reset role");
    await db.query("select set_config('request.jwt.claim.sub', $1, false)", [user ?? ""]);
    if (user) await db.exec("set role authenticated");
  };
  const call = (fn, user) => async (command, payload = {}) => { await as(user); return (await one(`select public.${fn}($1, $2) r`, [command, payload])).r; };
  const stock = Object.fromEntries(Object.entries({ owner, admin, stores, sales, outside }).map(([k, v]) => [k, call("stock_authority_command", v)]));
  const metal = Object.fromEntries(Object.entries({ owner, admin, stores, sales, outside }).map(([k, v]) => [k, call("customer_metal_borrow_command", v)]));
  const kind = async name => (await stock.owner("overview")).kinds.find(row => row.kind === name);

  try {
    await seed("insert into companies(id, name) values ($1, 'A'), ($2, 'B')", [A, B]);
    for (const [user, company, role] of [[owner, A, "owner"], [admin, A, "admin"], [stores, A, "inventory_manager"], [sales, A, "sales"], [outside, B, "owner"]]) {
      await seed("insert into auth.users(id, email) values ($1, $2)", [user, `${user}@example.com`]);
      await seed("insert into app_users(id, company_id, email, full_name, role, is_active) values ($1, $2, $3, $4, $4, true)", [user, company, `${user}@example.com`, role]);
    }

    await t.test("a packaging balance is closed only when it agrees with the ledger and has a signed opening", async () => {
      const film = id(30);
      // Stock that existed before the ledger: no posting explains it.
      await seed("insert into packaging_materials(id, company_id, material_code, material_name, material_type, unit, current_stock, consumption_rate) values ($1, $2, 'FILM', 'Stretch film', 'stretch_film', 'kg', 100, 1)", [film, A]);
      assert.equal((await kind("packaging")).differences, 1);
      await assert.rejects(stock.owner("close_kind", { kind: "packaging", reason: "Counted on 24 December" }), /differ from the ledger/);
      await as(null);
      await db.query("update packaging_materials set current_stock = 90 where id = $1", [film]);
      const observed = await kind("packaging");
      assert.deepEqual([observed.differences, observed.unsigned], [0, 1]);
      await assert.rejects(stock.owner("close_kind", { kind: "packaging", reason: "Counted on 24 December" }), /no signed count/);
      await as(null);
      const account = await one("select id from stock_ledger_accounts where material_kind = 'packaging' and material_id = $1", [film]);
      await seed("insert into stock_opening_verifications(company_id, account_id, request_id, actor_staff_id, actor_name, custody, weight_kg, pieces, length_m, evidence) values ($1, $2, $3, $4, 'owner', 'compatibility', 90, 0, 0, 'Signed sheet 12')", [A, account.id, id(31), owner]);
      await assert.rejects(stock.admin("close_kind", { kind: "packaging", reason: "Counted on 24 December" }), error => error.code === "42501");
      await stock.owner("close_kind", { kind: "packaging", reason: "Counted on 24 December" });
      assert.equal((await kind("packaging")).closed.reason, "Counted on 24 December");
      await assert.rejects(stock.owner("close_kind", { kind: "packaging", reason: "Counted on 24 December" }), /already closed/);
      // From here an unexplained balance is refused; a posted receipt is not.
      const tape = id(32);
      await seed("insert into packaging_materials(id, company_id, material_code, material_name, material_type, unit, current_stock, consumption_rate) values ($1, $2, 'TAPE', 'Tape', 'stretch_film', 'pcs', 40, 1)", [tape, A]);
      await as(null);
      await assert.rejects(db.query("update packaging_materials set current_stock = 35 where id = $1", [tape]), /never been posted/);
      await db.query("update packaging_materials set current_stock = 95 where id = $1", [film]);
      await stock.owner("reopen_kind", { kind: "packaging", reason: "Tape was missed in the count" });
      await as(null);
      await db.query("update packaging_materials set current_stock = 35 where id = $1", [tape]);
      assert.equal((await kind("packaging")).closed, null);
      await assert.rejects(stock.sales("overview"), error => error.code === "42501");
      assert.deepEqual((await stock.outside("overview")).kinds.map(row => row.records), Array(9).fill(0));
    });

    await t.test("an old billet lot with no physical match is resolved by two people, then intake closes", async () => {
      const [lot, twin] = [id(40), id(41)];
      for (const [lotId, number] of [[lot, "OLD-1"], [twin, "OLD-2"]]) {
        await as(null);
        await db.query("insert into private.billet_batches(id, company_id, batch_number, alloy, temper, total_weight_kg, available_weight_kg, received_date, status) values ($1, $2, $3, '6063', 'T5', 500, 500, '2026-10-01', 'available')", [lotId, A, number]);
      }
      const proposal = { request_id: id(42), lot_id: lot, outcome: "used_before_go_live", evidence: "Press log pages 11 to 14, October" };
      assert.equal((await stock.stores("propose_lot", proposal)).status, "proposed");
      assert.equal((await stock.stores("propose_lot", proposal)).id, id(42));
      await assert.rejects(stock.stores("propose_lot", { ...proposal, request_id: id(43) }), /already has a resolution/);
      await assert.rejects(stock.stores("decide_lot", { id: id(42), decision: "confirmed" }), error => error.code === "42501");
      await stock.owner("propose_lot", { request_id: id(44), lot_id: twin, outcome: "entered_twice", duplicate_of_id: lot, evidence: "Same challan 881 keyed twice" });
      await assert.rejects(stock.owner("decide_lot", { id: id(44), decision: "confirmed" }), /second person/);
      await assert.rejects(stock.owner("close_kind", { kind: "legacy_billet", reason: "All old lots resolved" }), /2 old billet lot/);
      await stock.owner("decide_lot", { id: id(42), decision: "confirmed" });
      await stock.admin("decide_lot", { id: id(44), decision: "refused", note: "Weights differ on the challan" });
      await stock.owner("propose_lot", { request_id: id(45), lot_id: twin, outcome: "never_received", evidence: "Truck returned, gate book 9 October" });
      await stock.admin("decide_lot", { id: id(45), decision: "confirmed" });
      await as(null);
      assert.deepEqual(await rows("select batch_number, status, available_weight_kg::float kg, total_weight_kg::float total from private.billet_batches order by 1"),
        [{ batch_number: "OLD-1", status: "consumed", kg: 0, total: 500 }, { batch_number: "OLD-2", status: "cancelled", kg: 0, total: 500 }]);
      const list = await stock.owner("lots", { page: 1 });
      assert.deepEqual([list.total, list.waiting], [3, 0]);
      await stock.owner("close_kind", { kind: "legacy_billet", reason: "All old lots resolved" });
      await as(null);
      await assert.rejects(db.query("insert into private.billet_batches(company_id, batch_number, alloy, temper, total_weight_kg, available_weight_kg, received_date, status) values ($1, 'NEW-1', '6063', 'T5', 10, 10, '2026-12-01', 'available')", [A]), /Old billet lots are closed/);
    });

    await t.test("borrowed customer metal stays the customer's, needs a second person, and comes back in parts", async () => {
      await seed("insert into customers(id, company_id, customer_name) values ($1, $3, 'Lender Aluminium'), ($2, $3, 'Borrowing Windows')", [lender, borrower, A]);
      await seed("insert into aluminium_profiles(id, company_id, profile_code, profile_name, section_weight_kg_per_m) values ($1, $2, 'P-1', 'Track', 1)", [profile, A]);
      for (const [order, customer, job, number] of [[lenderOrder, lender, lenderJob, "L"], [borrowerOrder, borrower, borrowerJob, "B"]]) {
        await seed("insert into orders(id, company_id, order_number, customer_id, order_date, current_stage) values ($1, $2, $3, $4, '2026-12-01', 'order_confirmed')", [order, A, `ORD-${number}`, customer]);
        await seed("insert into production_jobs(id, company_id, order_id, profile_id, job_number, status, planned_date, planned_quantity_kg) values ($1, $2, $3, $4, $5, 'planned', '2026-12-20', 300)", [job, A, order, profile, `JOB-${number}`]);
      }
      await seed("insert into toll_agreements(id, company_id, customer_id, revision, material_spec, alloy, permitted_mixing, conversion_rate_per_kg, billing_basis, status, created_by, approved_by, approved_at) values ($1, $2, $3, 1, 'Billet 7 inch', '6063', false, 40, 'output_kg', 'approved', $4, $5, now())", [id(50), A, lender, stores, owner]);
      await as(null);
      await db.query("insert into toll_receipts(id, company_id, receipt_number, customer_id, received_kg, challan_ref, alloy, location, quality_status, inspected_by, inspected_at, received_by) values ($1, $2, 'TR-1', $3, 1000, 'CH-1', '6063', 'Yard', 'accepted', $4, now(), $5)", [receipt, A, lender, owner, stores]);
      const custody = async () => { await as(null); return Object.fromEntries((await rows("select custody, sum(quantity)::float kg from stock_movements m join stock_ledger_accounts a on a.id = m.account_id where a.material_kind = 'customer_metal' group by 1")).map(row => [row.custody, row.kg])); };
      const tomorrow = (await one("select (private.business_today() + 7)::text d")).d;
      const ask = { request_id: id(60), receipt_id: receipt, borrowing_job_id: borrowerJob, quantity_kg: 300, reason: "Billets for this order arrive on Friday", customer_consent: "Mr Shah by phone, 24 Dec", replace_by: tomorrow };

      await assert.rejects(metal.stores("request", { ...ask, borrowing_job_id: lenderJob }), /own customer/);
      await assert.rejects(metal.stores("request", { ...ask, quantity_kg: 1000.001 }), /Only 1000 kg/);
      await assert.rejects(metal.sales("request", ask), error => error.code === "42501");
      const made = await metal.stores("request", ask);
      assert.equal((await metal.stores("request", ask)).number, made.number);
      assert.deepEqual(await custody(), { customer_raw: 1000 });
      await assert.rejects(metal.stores("approve", { id: made.id }), error => error.code === "42501");
      await metal.owner("approve", { id: made.id, note: "Agreed with the customer" });
      assert.deepEqual(await custody(), { customer_raw: 700, customer_lent: 300 });
      await as(null);
      const position = (await one("select private.toll_position($1, $2) p", [A, lender])).p;
      assert.deepEqual([position.totals.usable_kg, position.totals.lent_kg, position.receipts[0].returnable_kg], [700, 300, 700]);
      await assert.rejects(metal.stores("request", { ...ask, request_id: id(61), quantity_kg: 701 }), /Only 700 kg/);
      await as(null);
      const movement = (await one("select id from toll_movements where kind = 'borrow'")).id;
      await assert.rejects(db.query("update toll_movements set status = 'reversed' where id = $1", [movement]), /recording its replacement/);

      await metal.stores("replace", { id: made.id, request_id: id(62), quantity_kg: 120, reference: "GRN-77" });
      await metal.stores("replace", { id: made.id, request_id: id(62), quantity_kg: 120, reference: "GRN-77" });
      assert.deepEqual(await custody(), { customer_raw: 820, customer_lent: 180 });
      await assert.rejects(metal.stores("replace", { id: made.id, request_id: id(63), quantity_kg: 181, reference: "GRN-78" }), /180 kg/);
      assert.equal((await metal.stores("replace", { id: made.id, request_id: id(64), quantity_kg: 180, reference: "GRN-78" })).status, "replaced");
      assert.deepEqual(await custody(), { customer_raw: 1000, customer_lent: 0 });
      const record = await metal.owner("get", { id: made.id });
      assert.deepEqual(record.movements.map(row => [row.kind, row.kg]), [["borrow", 300], ["borrow_replace", 120], ["borrow_replace", 180]]);
      const other = await metal.stores("request", { ...ask, request_id: id(65) });
      await metal.owner("refuse", { id: other.id, note: "Billets arrived" });
      const list = await metal.owner("list", { page: 1, search: "Lender" });
      assert.deepEqual([list.total, list.summary.outstanding_kg, list.rows.map(row => row.status).sort()], [2, 0, ["refused", "replaced"]]);
      assert.equal((await metal.outside("list")).total, 0);
      await assert.rejects(metal.outside("get", { id: made.id }), /not available/);
      await as(stores);
      assert.equal((await rows("select 1 from search_records($1)", [made.number])).length >= 1, true);
    });
  } finally {
    await db.close();
  }
});
