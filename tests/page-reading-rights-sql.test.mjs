import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { createPhase4Fixture } from "../scripts/lib/fs-phase4-fixture.mjs";
import { ids } from "../scripts/lib/fs-planning-fixture.mjs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
require("tsx/cjs");
const { moduleConfigs } = require("../components/modules/operations/module-config.ts");
const { moduleFormProjection } = require("../components/modules/operations/read-projections.ts");

// A page that reads a table directly needs a read grant as well as a row policy. Without the grant the API answers
// "permission denied" and the page quietly shows less (migration 20261229120000).
let f;
test.before(async () => { f = await createPhase4Fixture(); });
test.after(async () => { await f?.close(); });
test.beforeEach(async () => { await f.start(); });
test.afterEach(async () => { await f.rollback(); });

/** Top-level column names of a select list; embedded records and "*" are left out. */
function columns(select) {
  const parts = [""];
  let depth = 0;
  for (const letter of select) {
    if (letter === "(") depth += 1;
    if (letter === ")") depth -= 1;
    if (letter === "," && depth === 0) parts.push(""); else parts[parts.length - 1] += letter;
  }
  return parts.map(part => part.trim().split(":").pop().trim()).filter(part => /^[a-z_0-9]+$/.test(part));
}

/** Columns a query filters or sorts by; the database needs the read grant for those too. */
function filters(chain) {
  return [...chain.matchAll(/\.(?:eq|neq|in|is|gt|gte|lt|lte|like|ilike|not|order|contains)\(\s*"([a-z_0-9]+)"/g)].map(match => match[1]);
}

test("every column a page reads directly is open to signed-in staff", async () => {
  const tables = new Map((await f.db.query(`select c.relname, array_agg(a.attname::text) all_columns,
      array_agg(a.attname::text) filter (where has_column_privilege('authenticated', c.oid, a.attnum, 'select')) open_columns
    from pg_class c join pg_attribute a on a.attrelid=c.oid and a.attnum>0 and not a.attisdropped
    where c.relnamespace='public'::regnamespace and c.relkind in ('r','v','p') group by 1`)).rows.map(row => [row.relname, row]));
  const refused = [];
  let read = 0;
  for (const folder of ["app", "components", "lib"]) for (const entry of readdirSync(folder, { recursive: true })) {
    const file = `${folder}/${String(entry).replaceAll("\\", "/")}`;
    if (!/\.tsx?$/.test(file)) continue;
    const text = readFileSync(file, "utf8");
    // Server jobs and public links read with the service role after their own checks.
    if (/createAdminClient|createServiceClient|SERVICE_ROLE/.test(text)) continue;
    for (const [, table, , select, chain] of text.matchAll(/\.from\("(\w+)"\)\s*\.select\(\s*(["`])([^"`$]*)\2((?:(?!\.from\(|;|\bdb\.|\bsupabase\.)[\s\S])*)/g)) {
      const found = tables.get(table);
      if (!found) continue;
      read += 1;
      const closed = [...new Set([...columns(select), ...filters(chain)])].filter(column => found.all_columns.includes(column) && !found.open_columns?.includes(column));
      if (closed.length) refused.push(`${file}: ${table} (${closed.join(", ")})`);
    }
  }
  assert.ok(read > 500, `only ${read} queries were read`);
  assert.deepEqual(refused, []);
});

test("every shared Edit form loads only columns that exist and are open to signed-in staff", async () => {
  const closed = [];
  let checked = 0;
  for (const [key, config] of Object.entries(moduleConfigs)) {
    if (!config.schema || !config.fields?.length) continue;
    checked += 1;
    const from = config.readTable ?? config.table;
    const { rows } = await f.db.query(`select c from unnest($2::text[]) c where not exists (select 1 from pg_attribute a where a.attrelid=$1::regclass and a.attname=c and not a.attisdropped
      and has_column_privilege('authenticated', a.attrelid, a.attnum, 'select'))`, [`public.${from}`, moduleFormProjection(config).split(", ")]);
    closed.push(...rows.map(row => `${key}: ${from}.${row.c}`));
  }
  assert.ok(checked > 10, `only ${checked} forms were checked`);
  assert.deepEqual(closed, []);
});

test("every team queue on the dashboard reads only columns that are open to signed-in staff", async () => {
  const source = readFileSync("lib/dashboard/my-work.ts", "utf8");
  const queues = [...source.matchAll(/\{ table: "(\w+)", roles: \[[^\]]*\], title: "([^"]+)"[^\n]*? select: "([^"]+)"/g)];
  assert.ok(queues.length >= 5, `only ${queues.length} queues were read`);
  for (const [, table, title, select] of queues) {
    const from = table === "quotes" ? "quotes_authorized" : table;
    const wanted = [...new Set([...columns(select), "company_id", ...(["quotes", "invoices"].includes(table) ? ["deleted_at"] : [])])];
    const { rows } = await f.db.query("select c from unnest($2::text[]) c where not has_column_privilege('authenticated', $1::regclass, c, 'select')", [`public.${from}`, wanted]);
    assert.deepEqual(rows.map(row => row.c), [], `${title} (${from})`);
  }
});

test("the opened pages show no price or cost, the labour rate only to owner and admin, and rows only by each policy", async () => {
  for (const [table, column] of [["production_jobs", "internal_cost"], ["production_jobs", "net_rate"], ["invoice_items", "margin"], ["invoice_items", "supplier_rate"], ["packing_list_items", "net_rate"],
    ["packing_list_items", "internal_note"], ["company_settings", "minimum_margin_percent"], ["quality_ncrs", "description"]])
    for (const actor of [ids.owner, ids.quality, ids.sales]) await assert.rejects(() => f.asUser(`select ${column} from public.${table}`, [], actor), /permission denied/, `${table}.${column}`);
  await f.seed("insert into maintenance_cost_settings(company_id,labour_rate_per_hour,reason,updated_by) values($1,250,'Rights test',$2) on conflict (company_id) do nothing", [ids.company, ids.owner]);
  const rate = async actor => (await f.asUser("select labour_rate_per_hour from public.maintenance_cost_settings", [], actor)).length;
  assert.deepEqual([await rate(ids.owner), await rate(ids.quality), await rate(ids.production), await rate(ids.sales)], [1, 0, 0, 0]);
  const ncr = f.next(), invoice = f.next(), line = f.next();
  await f.seed("insert into quality_ncrs(id,company_id,ncr_number,status,source_kind,source_id,title,created_by) values($1,$2,'NCR-RIGHTS-1','open','job',$4,'Reading rights',$3)", [ncr, ids.company, ids.quality, ids.job]);
  await f.seed("insert into invoice_items(id,company_id,invoice_id,item_description,quantity,line_kind,source_line_id,source_record_id) values($1,$2,$3,'Sliding track',10,'goods',$4,$5)", [line, ids.company, invoice, f.next(), f.next()]);
  const sees = async (sql, id, actor) => (await f.asUser(sql, [id], actor)).length;
  const readNcr = "select status from public.quality_ncrs where id=$1", readLine = "select packing_list_item_id from public.invoice_items where id=$1 and line_kind='goods'";
  assert.deepEqual([await sees(readNcr, ncr, ids.quality), await sees(readNcr, ncr, ids.sales)], [1, 0]);
  assert.deepEqual([await sees(readLine, line, ids.owner), await sees(readLine, line, ids.quality), await sees(readLine, line, ids.sales)], [1, 0, 0]);
});

test("press samples open to the roles their policy names, and to nobody else", async () => {
  const [trigger, plan, sample] = [f.next(), f.next(), f.next()];
  await f.seed("insert into qc_sample_requirements(id,company_id,production_job_id,trigger_id,plan_id,kind,occurrence_key,status,blocks_release) values($1,$2,$3,$4,$5,'nth_push','push:rights','open',true)", [sample, ids.company, ids.job, trigger, plan]);
  await f.seed("insert into qc_sample_results(company_id,requirement_id,item_id,observed,outcome,recorded_by) values($1,$2,$3,1.2,'fail',$4)", [ids.company, sample, f.next(), ids.quality]);
  const read = async actor => (await f.asUser("select s.id, s.status, r.outcome from public.qc_sample_requirements s join public.qc_sample_results r on r.requirement_id=s.id where s.id=$1", [sample], actor));
  assert.deepEqual((await read(ids.quality)).map(row => [row.status, row.outcome]), [["open", "fail"]]);
  assert.deepEqual(await read(ids.sales), []);
  for (const sql of ["select waive_reason from public.qc_sample_requirements", "select observed from public.qc_sample_results", "update public.qc_sample_requirements set status='waived'", "delete from public.qc_sample_results"])
    await assert.rejects(() => f.asUser(sql, [], ids.quality), /permission denied/, sql);
});
