import assert from "node:assert/strict";
import test from "node:test";
import { createPhase4Fixture, ids } from "../scripts/lib/fs-phase4-fixture.mjs";

// P6-F1 (migration 20261215200000): purchase prices on aluminium scrap and external aluminium lots are readable only
// by owner, admin and accounts. Synthetic data only.
let f;
test.before(async () => { f = await createPhase4Fixture(); });
test.after(async () => { await f?.close(); });
test.beforeEach(async () => { await f.start(); });
test.afterEach(async () => { await f.rollback(); });

const PRICES = ["rate", "base_amount", "tax_amount", "freight_amount", "discount_amount", "total_amount"];
const TABLES = { foundry_aluminium_scrap: "scrap_number", foundry_external_aluminium_sources: "source_number" };

async function lots() {
  const scrap = f.nextId(), source = f.nextId();
  await f.seed(`insert into foundry_aluminium_scrap(id,company_id,scrap_number,scrap_source,weight_kg,available_weight_kg,scrap_quality,status,received_date,alloy,vendor_id,
      rate,base_amount,tax_amount,freight_amount,discount_amount,total_amount)
    values($1,$2,'SCR-P6F1','incoming',100,100,'clean','available',current_date,'6063',$3,210,21000,3780,500,100,25180)`, [scrap, ids.company, ids.vendor]);
  await f.seed(`insert into foundry_external_aluminium_sources(id,company_id,source_number,item_type,weight_kg,available_weight_kg,source_origin,status,received_date,alloy,vendor_id,
      rate,base_amount,tax_amount,freight_amount,discount_amount,total_amount)
    values($1,$2,'EXT-P6F1','aluminum_chips',50,50,'purchase','available',current_date,'6063',$3,240,12000,2160,0,0,14160)`, [source, ids.company, ids.vendor]);
  return { foundry_aluminium_scrap: scrap, foundry_external_aluminium_sources: source };
}

test("P6-F1 foundry and production roles cannot read lot prices from the table directly", async () => {
  const lot = await lots();
  for (const [table, number] of Object.entries(TABLES)) {
    for (const actor of [ids.production, ids.productionManager, ids.quality, ids.viewer]) {
      const [row] = await f.asUser(`select id, ${number}, weight_kg, status from ${table} where id=$1`, [lot[table]], actor);
      assert.ok(row?.id, `${table}: non-price columns stay readable`);
      for (const column of PRICES) {
        await assert.rejects(f.asUser(`select ${column} from ${table} where id=$1`, [lot[table]], actor), { code: "42501" }, `${table}.${column}`);
      }
      await assert.rejects(f.asUser(`select * from ${table} where id=$1`, [lot[table]], actor), { code: "42501" });
    }
  }
});

test("P6-F1 authorized views keep every column and show prices only to owner, admin and accounts", async () => {
  const lot = await lots();
  for (const table of Object.keys(TABLES)) {
    const { rows: columns } = await f.db.query("select count(*)::int n from information_schema.columns where table_schema='public' and table_name=$1", [table]);
    const { rows: viewColumns } = await f.db.query("select count(*)::int n from information_schema.columns where table_schema='public' and table_name=$1", [`${table}_authorized`]);
    assert.equal(viewColumns[0].n, columns[0].n, `${table}_authorized carries every column`);
    for (const actor of [ids.owner, ids.admin, ids.accounts]) {
      const [row] = await f.asUser(`select * from ${table}_authorized where id=$1`, [lot[table]], actor);
      for (const column of PRICES) assert.notEqual(row[column], null, `${table}.${column} for finance`);
    }
    for (const actor of [ids.production, ids.productionManager, ids.quality, ids.viewer]) {
      const [row] = await f.asUser(`select * from ${table}_authorized where id=$1`, [lot[table]], actor);
      assert.ok(row?.id && Number(row.weight_kg) > 0);
      for (const column of PRICES) assert.equal(row[column], null, `${table}.${column} hidden`);
    }
    const [foreign] = await f.asUser(`select count(*)::int n from ${table}_authorized`, [], ids.foreign);
    assert.equal(foreign.n, 0, "another company sees no lots");
  }
  const anon = await f.db.query("select has_table_privilege('anon','public.foundry_aluminium_scrap_authorized','select') v, has_column_privilege('anon','public.foundry_aluminium_scrap','scrap_number','select') c");
  assert.deepEqual(anon.rows[0], { v: false, c: false });
});

test("P6-F1 the generic database page reads the authorized view, so production sees lots without prices", async () => {
  await lots();
  for (const [module, table] of [["foundry_scrap", "foundry_aluminium_scrap"], ["foundry_external_sources", "foundry_external_aluminium_sources"]]) {
    const [page] = await f.asUser("select public.get_operation_database_page($1,'','{}'::jsonb,null,'asc',1,null,null) data", [module], ids.production);
    const text = JSON.stringify(page.data);
    assert.match(text, /P6F1/, `${table} rows are listed`);
    for (const value of ["21000", "25180", "12000", "14160"]) assert.doesNotMatch(text, new RegExp(`"(?:rate|base_amount|total_amount)":${value}`));
  }
});
