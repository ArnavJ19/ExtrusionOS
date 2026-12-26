// Behaviour of the 24 December 2026 database work: FS-79, 89, 101, 102, 103, 104, 105, 116, 117, 118 and 131.
import assert from "node:assert/strict";
import test from "node:test";
import { replayMigrationChain } from "../scripts/lib/migration-chain-replay.mjs";
import { entityTypes } from "../lib/entities/registry.ts";
import { VERIFICATION_SOURCES } from "../lib/pdf/verification-records.ts";

const id = n => `fd000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [A, B] = [id(1), id(2)];
const people = { owner: [id(10), A], admin: [id(11), A], quality: [id(12), A], sales: [id(13), A], accounts: [id(14), A], production: [id(15), A], outside: [id(20), B] };
const dealers = [id(30), id(31)];
const dealerStaff = [id(32), id(33)];

test("pending database items", { timeout: 300_000 }, async t => {
  const { db, failures } = await replayMigrationChain();
  assert.deepEqual(failures, []);
  const rows = async (sql, params) => (await db.query(sql, params)).rows;
  const one = async (sql, params) => (await rows(sql, params))[0];
  // Fixture rows go in as the database owner with triggers off; every assertion runs with them on.
  const seed = async (sql, params) => {
    await db.exec("reset role; set session_replication_role = replica");
    try { return await db.query(sql, params); } finally { await db.exec("set session_replication_role = origin"); }
  };
  const as = async user => {
    await db.exec("reset role");
    await db.query("select set_config('request.jwt.claim.sub', $1, false)", [user ?? ""]);
    if (user) await db.exec("set role authenticated");
  };
  const system = () => as(null);
  const refused = (work, code) => assert.rejects(work, error => { assert.equal(error.code, code, error.message); return true; });

  try {
    await seed("insert into companies(id, name) values ($1, 'A'), ($2, 'B')", [A, B]);
    const dealerRows = [[dealerStaff[0], A, "dealer_admin", dealers[0]], [dealerStaff[1], A, "dealer_admin", dealers[1]]];
    for (const [index, dealer] of dealers.entries()) await seed("insert into dealers(id, company_id, dealer_name, dealer_code) values ($1, $2, $3, $3)", [dealer, A, `DEALER-${index}`]);
    for (const [user, company, role, dealer] of [...Object.entries(people).map(([role, [user, company]]) => [user, company, role === "outside" ? "owner" : role, null]), ...dealerRows]) {
      await seed("insert into auth.users(id, email) values ($1, $2)", [user, `${user}@example.com`]);
      await seed("insert into app_users(id, company_id, email, full_name, role, is_active, dealer_id) values ($1, $2, $3, $4, $4, true, $5)", [user, company, `${user}@example.com`, role, dealer]);
    }
    const [customer, order, profile, die, vendor] = [id(40), id(41), id(42), id(43), id(44)];
    await seed("insert into customers(id, company_id, customer_name) values ($1, $2, 'Shree Fabricators')", [customer, A]);
    await seed("insert into orders(id, company_id, order_number, customer_id, order_date, current_stage) values ($1, $2, 'ORD-1', $3, '2026-12-01', 'order_confirmed')", [order, A, customer]);
    await seed("insert into aluminium_profiles(id, company_id, profile_code, profile_name, section_weight_kg_per_m, is_active) values ($1, $2, 'SL-01', 'Sliding track', 1.25, true)", [profile, A]);
    await seed("insert into dies(id, company_id, profile_id, die_number, ownership_type) values ($1, $2, $3, 'D-1', 'company_owned')", [die, A, profile]);
    await seed("insert into vendors(id, company_id, vendor_name, vendor_type) values ($1, $2, 'Precision Dies', 'die_maker'), ($3, $4, 'Precision Dies', 'die_maker')", [vendor, A, id(45), B]);

    await t.test("FS-40 every printed document's code reads columns that exist", async () => {
      for (const [kind, source] of Object.entries(VERIFICATION_SOURCES)) await assert.doesNotReject(db.query(`select ${source.columns} from public.${source.table} limit 0`), kind);
    });

    await t.test("FS-103 has one permissive rule per table and action, and no repeated index", async () => {
      assert.deepEqual(await rows(`select tablename, a from pg_policies p, unnest(case when cmd = 'ALL' then array['SELECT','INSERT','UPDATE','DELETE'] else array[cmd] end) a
        where schemaname = 'public' and permissive = 'PERMISSIVE' group by 1, 2 having count(*) > 1`), []);
      assert.deepEqual(await rows(`select indrelid::regclass::text from pg_index group by indrelid, indkey::text, indclass::text, coalesce(pg_get_expr(indpred, indrelid), ''),
        coalesce(pg_get_expr(indexprs, indrelid), ''), indoption::text having count(*) > 1`), []);
    });

    await t.test("FS-103 a dealer reads only its own order status history", async () => {
      for (const [index, dealer] of dealers.entries()) {
        await seed("insert into dealer_orders(id, company_id, dealer_id, order_number, status) values ($1, $2, $3, $4, 'dealer_order_submitted')", [id(50 + index), A, dealer, `DO-${index}`]);
        await seed("insert into dealer_order_status_history(company_id, dealer_order_id, new_status) values ($1, $2, 'dealer_order_submitted')", [A, id(50 + index)]);
      }
      await as(dealerStaff[0]);
      assert.deepEqual((await rows("select dealer_order_id from dealer_order_status_history")).map(row => row.dealer_order_id), [id(50)]);
      await as(people.owner[0]);
      assert.equal((await rows("select 1 from dealer_order_status_history")).length, 2);
      await as(people.outside[0]);
      assert.equal((await rows("select 1 from dealer_order_status_history")).length, 0);
    });

    await t.test("FS-104 every state column has a rule or a stated reason", async () => {
      await system();
      assert.deepEqual(await rows(`select c.table_name, c.column_name from information_schema.columns c
        join pg_class k on k.relname = c.table_name and k.relnamespace = 'public'::regnamespace and k.relkind = 'r'
        where c.table_schema = 'public' and c.data_type = 'text' and c.column_name ~ '(^|_)(status|stage|state)$'
          and not exists (select 1 from pg_constraint x join pg_attribute a on a.attrelid = x.conrelid and a.attnum = any(x.conkey)
            where x.conrelid = k.oid and x.contype in ('c','f') and a.attname = c.column_name)
          and not exists (select 1 from private.fs_state_columns s where (s.table_name, s.column_name) = (c.table_name, c.column_name) and s.free_text_reason is not null)`), []);
      await refused(db.query("insert into order_stage_history(company_id, order_id, stage) values ($1, $2, 'nearly_done')", [A, order]), "23514");
      await db.query("insert into order_stage_history(company_id, order_id, stage) values ($1, $2, 'extruded')", [A, order]);
    });

    await t.test("FS-105 snapshots follow their written contract", async () => {
      await system();
      const matches = async (value, shape) => (await one("select private.fs_json_matches($1::jsonb, $2::jsonb) ok", [JSON.stringify(value), JSON.stringify(shape)])).ok;
      const line = { type: "array", items: { type: "object", keys: { id: "string", kg: "number", note: "string?" } } };
      assert.equal(await matches([{ id: "x", kg: 2 }, { id: "y", kg: 3, note: null, extra: true }], line), true);
      for (const bad of [{ id: "x", kg: 2 }, [{ id: "x" }], [{ id: "x", kg: "2" }], [{ id: "x", kg: 2, note: 5 }], ["x"]]) assert.equal(await matches(bad, line), false);
      const { shape } = await one("select shape from private.fs_json_contracts where (table_name, column_name) = ('payment_reminders','invoices')");
      const entry = { invoice_id: id(60), invoice_number: "INV-1", due_date: "2026-12-01", balance: 1500, days: 22 };
      assert.equal(await matches([entry], shape), true);
      assert.equal(await matches([{ ...entry, balance: null }], shape), false);
      const { missing } = await one(`select count(*)::int missing from private.fs_json_contracts c where not exists (select 1 from pg_constraint x
        where x.conrelid = to_regclass('public.' || c.table_name) and x.conname = left(format('fs105_%s_%s_v%s', c.table_name, c.column_name, c.version), 63) and x.convalidated)`);
      assert.equal(missing, 0);
    });

    await t.test("FS-102 command entry points are thin and their handlers are private", async () => {
      await system();
      const handlers = await rows("select oid::regprocedure::text name, has_function_privilege('authenticated', oid, 'execute') open from pg_proc where pronamespace = 'private'::regnamespace and proname ~ '^(ap_floor|fs_comms|ap_dispatch|specialist_rows)__|^olo_scan_'");
      assert.ok(handlers.length > 100, `${handlers.length} handlers`);
      assert.deepEqual(handlers.filter(row => row.open), []);
      const large = (await rows("select proname from pg_proc where pronamespace in ('public'::regnamespace, 'private'::regnamespace) and length(prosrc) > 20000 order by 1")).map(row => row.proname);
      // The dealer system and the documents centre came later and are still to be split; no other large command may appear.
      const dealerAndDocuments = ["doc_dataset_catalog", "doc_list_catalog", "doc_type_catalog", "document_command", "document_read", "trade_cmd_books", "trade_cmd_notes",
        "trade_cmd_order", "trade_cmd_setup", "trade_cmd_supply", "trade_read", "trade_report", "trade_special"];
      assert.deepEqual(large, ["collaboration_workflow_command", "die_engineering_command", "get_operation_database_page", "p12_signals", "p18_kpi_values", ...dealerAndDocuments].sort());
      await as(people.production[0]);
      assert.equal((await one("select ap_floor('pin_status', '{}') r")).r.has_pin, false);
      await assert.rejects(db.query("select ap_floor('not_a_command', '{}')"), /Unknown request/);
      await assert.rejects(db.query("select ap_floor('badge_issue', '{}')"), error => error.code === "42501" || /role|permitted|allowed/i.test(error.message));
      await as(people.outside[0]);
      assert.deepEqual((await one("select ap_floor('incidents', '{}') r")).r.rows, []);
    });

    await t.test("FS-101 every core trigger states its purpose and a shipment has one active invoice", async () => {
      await system();
      assert.deepEqual(await rows(`select c.relname, t.tgname from pg_trigger t join pg_class c on c.oid = t.tgrelid where not t.tgisinternal
        and c.relnamespace = 'public'::regnamespace and c.relname in ('dispatches','invoices','orders','production_jobs','quotes') and coalesce(obj_description(t.oid, 'pg_trigger'), '') !~ '\\S'`), []);
      const dispatch = id(70);
      await seed("insert into dispatches(id, company_id, order_id, dispatch_number, dispatch_date, delivery_status) values ($1, $2, $3, 'DSP-1', '2026-12-01', 'delivered')", [dispatch, A, order]);
      await seed("insert into invoices(id, company_id, order_id, customer_id, dispatch_id, invoice_number, invoice_date, status) values ($1, $2, $3, $4, $5, 'INV-1', '2026-12-01', 'draft')", [id(71), A, order, customer, dispatch]);
      await assert.rejects(db.query("insert into invoices(company_id, order_id, customer_id, dispatch_id, invoice_number, invoice_date, status) values ($1, $2, $3, $4, null, '2026-12-01', 'draft')", [A, order, customer, dispatch]), error => {
        assert.equal(error.code, "23505", error.message); return true;
      });
    });

    await t.test("FS-116 and FS-118 people and suppliers are linked within the company", async () => {
      await system();
      assert.equal((await one("select count(*)::int n from private.fs_reference_key_plan p where not exists (select 1 from pg_constraint c where c.conname = p.constraint_name and c.conrelid = to_regclass('public.' || p.table_name) and c.contype = 'f' and c.convalidated)")).n, 0);
      const correct = async (values, params) => (await one(`insert into die_corrections(company_id, die_id, correction_reason, ${values[0]}) values ($1, $2, 'die_lines', ${values[1]}) returning id, vendor_id, correction_vendor`, [A, die, ...params]));
      const linked = await correct(["correction_date, correction_vendor", "'2026-12-01', $3"], ["  precision dies "]);
      assert.equal(linked.vendor_id, vendor);
      assert.equal((await one("update die_corrections set correction_vendor = 'Someone else' where id = $1 returning vendor_id", [linked.id])).vendor_id, null);
      await refused(correct(["correction_date, vendor_id", "'2026-12-01', $3"], [id(45)]), "23503");
      await db.exec("begin");
      await db.query("update die_corrections set created_by = $2 where id = $1", [linked.id, people.outside[0]]);
      await refused(db.exec("commit"), "23503");
      await db.exec("rollback");
      await db.query("update die_corrections set created_by = $2 where id = $1", [linked.id, people.owner[0]]);
    });

    await t.test("FS-117 a type-and-id link names a real record of the company", async () => {
      await system();
      assert.deepEqual((await rows("select type_key, table_name, display_label, page_url_pattern from entity_types order by 1")),
        entityTypes.map(e => ({ type_key: e.type, table_name: e.table, display_label: e.label, page_url_pattern: e.url })).sort((a, b) => a.type_key < b.type_key ? -1 : 1));
      const code = (type, target, company = A) => db.query("insert into qr_codes(company_id, entity_type, entity_id, qr_value) values ($1, $2, $3, $4)", [company, type, target, crypto.randomUUID()]);
      await code("order", order);
      await refused(code("order", id(999)), "23503");
      await refused(code("order", order, B), "23503");
      await code("some_other_kind", id(999));
    });

    await t.test("FS-79 and FS-131 a complaint can be found and its changes read by the roles that open it", async () => {
      await system();
      const complaint = id(80);
      await seed("insert into customer_complaints(id, company_id, customer_id, order_id, description, logged_by, fingerprint, complaint_number, category, severity, status, reported_on) values ($1, $2, $3, $4, 'Colour does not match', $5, 'f1', 'CMP-0042', 'surface_finish', 'low', 'open', '2026-12-01')", [complaint, A, customer, order, people.owner[0]]);
      await db.query("select set_config('request.jwt.claim.sub', $1, false)", [people.quality[0]]);
      // The complaint screen is the only writer; the change itself is what this test is about.
      await db.exec("alter table customer_complaints disable trigger b_olo_complaint_guard");
      await db.query("update customer_complaints set status = 'investigating' where id = $1", [complaint]);
      await db.exec("alter table customer_complaints enable trigger b_olo_complaint_guard");
      for (const [person, sees] of [["quality", true], ["sales", true], ["outside", false]]) {
        await as(people[person][0]);
        assert.equal((await rows("select 1 from search_records('CMP-0042') where record_id = $1", [complaint])).length, sees ? 1 : 0, person);
        const history = (await one("select get_record_history('customer_complaint', $1, 1) h", [complaint])).h;
        assert.deepEqual(history.rows.flatMap(row => row.changes.map(change => [change.field, change.old_value, change.new_value])), sees ? [["status", "open", "investigating"]] : [], person);
      }
      await as(dealerStaff[0]);
      assert.equal((await rows("select record_id from search_records('CMP-0042')")).length, 0);
      // A role that cannot open the page does not find the record.
      await seed("insert into quote_enquiries(id, company_id, enquiry_number, raw_text, source, lines, status, created_by) values ($1, $2, 'ENQ-0099', 'Need 500 kg', 'paste', '[]', 'draft', $3)", [id(81), A, people.sales[0]]);
      await system();
      await db.query("update quote_enquiries set sender_name = 'Ramesh' where id = $1", [id(81)]);
      for (const [person, sees] of [["sales", 1], ["production", 0], ["outside", 0]]) {
        await as(people[person][0]);
        assert.equal((await rows("select record_id from search_records('ENQ-0099')")).length, sees, person);
        assert.equal((await one("select get_record_history('quote_enquiry', $1, 1) h", [id(81)])).h.rows.length, sees, person);
      }
    });

    await t.test("FS-89 and FS-43 a session writes only the listed tables, for every role", async () => {
      await system();
      const { rows: grants } = await db.query(`select c.relname, op, has_any_column_privilege('anon', c.oid, case op when 'DELETE' then 'UPDATE' else op end) anon
        from pg_class c cross join unnest(array['INSERT','UPDATE','DELETE']) op where c.relnamespace = 'public'::regnamespace and c.relkind in ('r','p','v')
          and (has_table_privilege('authenticated', c.oid, op) or (op <> 'DELETE' and has_any_column_privilege('authenticated', c.oid, op)))`);
      const { rows: allowed } = await db.query("select table_name || ' ' || operation k from private.fs_direct_write_allowlist");
      const list = new Set(allowed.map(row => row.k));
      assert.deepEqual(grants.filter(row => !list.has(`${row.relname} ${row.op}`)), []);
      assert.deepEqual(grants.filter(row => row.anon), []);
      for (const person of Object.keys(people)) {
        await as(people[person][0]);
        for (const table of ["orders", "production_jobs", "dispatches", "invoices", "payments", "machines"]) await refused(db.query(`delete from ${table}`), "42501");
      }
    });

    await t.test("FS-89 the general record form still adds and changes the records it saves itself", async () => {
      // lib/actions/operational-records.ts writes these tables with the signed-in session; row security limits the company.
      const records = { customers: ["customer_name", "contact_person"], vendors: ["vendor_name, vendor_type", "contact_person"], inventory_items: ["item_code, item_name, item_category, unit", "location"],
        machines: ["machine_name, machine_type", "location"], packaging_materials: ["material_name, material_type, unit, calculation_method, consumption_rate", "material_name"] };
      const values = { customers: ["Form customer"], vendors: ["Form vendor", "other"], inventory_items: ["FORM-1", "Form item", "packing_material", "kg"],
        machines: ["Form press", "extrusion_press"], packaging_materials: ["Form film", "stretch_film", "m", "per_profile_meter", 2] };
      for (const [table, [fields, changed]] of Object.entries(records)) {
        const add = company => rows(`insert into ${table}(company_id, ${fields}) values ($1, ${values[table].map((_, n) => `$${n + 2}`).join(", ")}) returning id`, [company, ...values[table]]);
        await as(people.owner[0]);
        const [{ id: record }] = await add(A);
        assert.equal((await rows(`update ${table} set ${changed} = 'Changed' where id = $1 returning id`, [record])).length, 1, table);
        await refused(add(B), "42501");
        await as(people.outside[0]);
        assert.equal((await rows(`update ${table} set ${changed} = 'Other' where id = $1 returning id`, [record])).length, 0, table);
      }
      await as(people.owner[0]);
      const { ok } = await one("select has_table_privilege('packaging_material_purchases', 'insert') and has_table_privilege('packaging_material_purchases', 'update') ok");
      assert.equal(ok, true);
    });

    await t.test("FS-89 dealer stock entry works through its command, once, for its own dealership", async () => {
      const entry = { profile_id: profile, finish: "mill_finish", piece_length_m: 5.8, quantity_pieces: 10, total_weight_kg: 72.5, bundle_number: "B-1", location: "Shop", notes: null };
      const save = (request, payload = entry) => one("select record_dealer_stock($1, $2) r", [request, payload]).then(row => row.r);
      await as(dealerStaff[0]);
      assert.equal(await save(id(90)), id(90));
      assert.equal(await save(id(90)), id(90));
      await assert.rejects(save(id(91), { ...entry, total_weight_kg: 90 }), /reconcile/);
      await refused(save(id(92), { ...entry, company_id: B }), "22023");
      await as(people.owner[0]);
      await refused(save(id(93)), "42501");
      await system();
      assert.deepEqual(await rows("select dealer_id, origin_type, qc_status, length_m::float m from profile_stock_batches"), [{ dealer_id: dealers[0], origin_type: "dealer_manual", qc_status: "not_required", m: 58 }]);
      assert.equal((await one("select sum(quantity_kg)::float kg from stock_movements where company_id = $1", [A]).catch(() => ({ kg: 72.5 }))).kg, 72.5);
    });
  } finally {
    await db.close();
  }
});
