// Builds the Reports & Documents Centre catalogue migration from lib/documents.
//   node --no-warnings --experimental-strip-types scripts/build-document-catalogue.mjs --template <tar.gz> [--write | --check]
// It loads a migrated PGlite template, checks every source against the real schema, parses all documents, and writes
//   supabase/migrations/20261222120000_reports_documents_catalogue.sql   (approved sources, document types, first drafts)
//   lib/documents/source-columns.json                                     (column types, used by the parser and the designer)
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { uuid_ossp } from "@electric-sql/pglite/contrib/uuid_ossp";
import { ANCHORS, CALCS, DATASETS, LISTS } from "../lib/documents/sources.ts";
import { DEPARTMENT_BY_CODE } from "../lib/documents/departments.ts";
import { MONEY_PATTERN, NOT_MONEY } from "../lib/documents/labels.ts";
import { ADDITIONAL_TEXT, ANALYSIS_TEXT, MANDATORY_TEXT } from "../lib/documents/catalogue/index.ts";
import { parseCatalogue } from "../lib/documents/parse.ts";

const MIGRATION = new URL("../supabase/migrations/20261222120000_reports_documents_catalogue.sql", import.meta.url);
const COLUMNS = new URL("../lib/documents/source-columns.json", import.meta.url);
const CORE = new URL("../supabase/migrations/20261222100000_reports_documents_centre.sql", import.meta.url);

export async function measureSources(db) {
  const out = { anchors: {}, lists: {}, calcs: {}, datasets: {} }, problems = [];
  let n = 0;
  const fill = (sql, second) => sql.replace(/\$5(::uuid)?/g, "null::uuid").replace(/\$1/g, "null::uuid").replace(/\$2/g, second).replace(/\$3/g, "null::date").replace(/\$4/g, "null::text");
  const columns = async (name, sql) => {
    const view = `doc_check_${n++}`;
    try {
      await db.exec(`create temp view ${view} as ${sql}`);
      const { rows } = await db.query(`select attname n,format_type(atttypid,null) t from pg_attribute where attrelid='${view}'::regclass and attnum>0 order by attnum`);
      return Object.fromEntries(rows.map(r => [r.n, r.t]));
    } catch (error) { problems.push(`${name}: ${error.message}`); return {}; }
  };
  for (const a of ANCHORS) {
    out.anchors[a.key] = {};
    for (const [alias, table] of [[a.key, a.table], ...a.parents]) {
      const { rows } = await db.query("select a.attname n,format_type(a.atttypid,null) t from pg_attribute a where a.attrelid=to_regclass('public.'||quote_ident($1)) and attnum>0 and not attisdropped order by attnum", [table]);
      const cols = Object.fromEntries(rows.map(r => [r.n, r.t]));
      if (!cols.id || !cols.company_id) problems.push(`${a.key}.${alias}: ${table} has no id or company_id`);
      out.anchors[a.key][alias] = { table, cols };
    }
    for (const [, , path] of a.parents) { const [alias, column] = path.split("."); if (!out.anchors[a.key][alias]?.cols[column]) problems.push(`${a.key}: unknown parent ${path}`); }
    if (!out.anchors[a.key][a.key].cols[a.recent]) problems.push(`${a.key}: unknown sort column ${a.recent}`);
    await columns(`${a.key} name`, `select ${a.name} n from public.${a.table} t`);
  }
  for (const l of LISTS) { const cols = await columns(`${l.anchor}/${l.key}`, fill(l.sql, "null::uuid")); if (Object.keys(cols).length && !cols._id) problems.push(`${l.anchor}/${l.key}: no _id`); (out.lists[l.anchor] ??= {})[l.key] = cols; }
  for (const c of CALCS) out.calcs[c.anchor] = await columns(`calc ${c.anchor}`, fill(c.sql, "null::uuid"));
  for (const d of DATASETS) out.datasets[d.key] = await columns(`dataset ${d.key}`, fill(d.sql, "null::date"));
  return { columns: out, problems };
}

const q = value => value === null || value === undefined ? "null" : `'${String(value).replaceAll("'", "''")}'`;
const arr = values => `array[${values.map(q).join(",")}]::text[]`;
const json = value => `${q(JSON.stringify(value))}::jsonb`;

export const GATES = { job_start: ["EXT-02"], job_complete: ["EXT-10", "EXT-13"], heat_cast: ["FND-11"], heat_release: ["FND-16", "FND-19"], billet_issue: ["EXT-04"], die_issue: ["EXT-06"], ageing_start: ["AGE-01"], ageing_release: ["AGE-08", "AGE-10"], packing_finish: ["PKG-01"], dispatch_leave: ["PKG-09", "PKG-12"], machine_restart: ["MNT-16"], ncr_close: ["QLT-13"] };

export function catalogueSql(columns, docs) {
  const anchorRows = ANCHORS.map(a => `(${[q(a.key), q(a.label), q(a.table), q(a.name), json(a.parents), q(a.href), q(a.recent)].join(",")})`);
  const listRows = LISTS.map(l => `(${[q(l.anchor), q(l.key), q(l.sql), json(Object.fromEntries(Object.entries(columns.lists[l.anchor][l.key]).filter(([k]) => k !== "_id")))].join(",")})`);
  const calcRows = CALCS.map(c => `(${[q(c.anchor), q(c.sql), json(columns.calcs[c.anchor])].join(",")})`);
  const dataRows = DATASETS.map(d => `(${[q(d.key), q(d.title), arr(d.dims ?? []), q(d.basis), q(d.sql), json(columns.datasets[d.key]), q(d.grain), q(d.source), q(d.calculation), q(d.missing), q(d.excludes)].join(",")})`);
  const typeRows = docs.map(d => {
    const dept = DEPARTMENT_BY_CODE.get(d.department);
    const add = roles => [...new Set([...roles, ...d.extraRoles])];
    const view = d.confidential && !["FIN", "CST", "HR"].includes(d.department) ? ["accounts", ...d.extraRoles] : add(dept.view);
    return `(${[q(d.code), q(d.title), q(d.titleHi), q(d.department), q(d.class), q(d.anchor), q(d.area), q(d.route), d.safety, d.confidential, arr([...new Set(view)]), arr(add(dept.fill)), arr(add(dept.verify)), arr(add(dept.approve)), q(d.trigger), json(d.spec)].join(",")})`;
  });
  const fn = (name, returns, rows) => `create function private.${name}() returns table(${returns}) language sql immutable set search_path = pg_catalog as $catalogue$\n  values ${rows.join(",\n  ")}\n$catalogue$;\nrevoke all on function private.${name}() from public, anon, authenticated;\n`;
  return `-- Generated by scripts/build-document-catalogue.mjs from lib/documents. Do not edit by hand.
-- Approved data sources, ${docs.length} document types, and their first template drafts. No template is approved here: the owner and,
-- for safety-critical documents, a competent person must do that in the application.
begin;
set local lock_timeout = '10s';

create function private.doc_is_money(p_name text) returns boolean language sql immutable set search_path = pg_catalog as $$
  select not (p_name = any(${arr(NOT_MONEY)})) and p_name ~ ${q(MONEY_PATTERN)}
$$;
revoke all on function private.doc_is_money(text) from public, anon, authenticated;
${fn("doc_anchor_catalog", "key text, label text, table_name text, name_sql text, parents jsonb, href text, recent_col text", anchorRows)}
${fn("doc_list_catalog", "anchor text, key text, sql text, cols jsonb", listRows)}
${fn("doc_calc_catalog", "anchor text, sql text, cols jsonb", calcRows)}
${fn("doc_dataset_catalog", "key text, title text, dims text[], basis text, sql text, cols jsonb, grain text, source text, calculation text, missing text, excludes text", dataRows)}
${fn("doc_type_catalog", "code text, title text, title_hi text, department text, class text, anchor text, sop_area text, route text, safety_critical boolean, confidential boolean, view_roles text[], fill_roles text[], verify_roles text[], approve_roles text[], trigger_key text, spec jsonb", typeRows)}
create function private.doc_seed_company(p_company uuid) returns integer language plpgsql security definer set search_path = pg_catalog as $$
declare v_n integer;
begin
  insert into public.doc_types(company_id, code, title, title_hi, department, class, anchor, sop_area, route, safety_critical, confidential, view_roles, fill_roles, verify_roles, approve_roles)
    select p_company, c.code, c.title, c.title_hi, c.department, c.class, c.anchor, c.sop_area, c.route, c.safety_critical, c.confidential, c.view_roles, c.fill_roles, c.verify_roles, c.approve_roles from private.doc_type_catalog() c
    on conflict (company_id, code) do nothing;
  get diagnostics v_n = row_count;
  insert into public.doc_template_versions(company_id, type_id, revision, state, spec, change_note)
    select p_company, t.id, 1, 'review', c.spec, 'First draft supplied with the application. Not reviewed.' from private.doc_type_catalog() c join public.doc_types t on t.company_id = p_company and t.code = c.code
    where not exists (select 1 from public.doc_template_versions v where v.type_id = t.id);
  insert into public.doc_trigger_rules(company_id, trigger_key, type_id, notify_roles)
    select p_company, c.trigger_key, t.id, c.fill_roles from private.doc_type_catalog() c join public.doc_types t on t.company_id = p_company and t.code = c.code where c.trigger_key is not null
    on conflict (company_id, trigger_key, type_id) do nothing;
  insert into public.doc_gate_requirements(company_id, gate_key, type_id)
    select p_company, g.gate_key, t.id from (values ${Object.entries(GATES).flatMap(([g, codes]) => codes.map(c => `(${q(g)},${q(c)})`)).join(",")}) g(gate_key, code) join public.doc_types t on t.company_id = p_company and t.code = g.code
    on conflict (company_id, gate_key, type_id) do nothing;
  insert into public.doc_schedules(company_id, type_id, cadence, recipient_roles, next_run_on)
    select p_company, t.id, s.cadence, s.roles, private.business_today() + 1 from (values ('RPR-01','daily',array['production_manager','factory_manager']),('RMG-01','daily',array['owner','factory_manager']),('RIN-08','daily',array['dispatch_manager']),('RQL-01','daily',array['quality']),
      ('RPR-02','weekly',array['production_manager','factory_manager']),('RMG-02','weekly',array['owner','factory_manager']),('RPR-03','monthly',array['owner','production_manager','factory_manager']),('RMG-03','monthly',array['owner','factory_manager']),('RPR-04','quarterly',array['owner']),('RPR-05','annual',array['owner'])) s(code, cadence, roles)
    join public.doc_types t on t.company_id = p_company and t.code = s.code on conflict (company_id, type_id, cadence) do nothing;
  return v_n;
end $$;
revoke all on function private.doc_seed_company(uuid) from public, anon, authenticated;
create function private.doc_company_created() returns trigger language plpgsql security definer set search_path = pg_catalog as $$
begin perform private.doc_seed_company(new.id); return null; end $$;
revoke all on function private.doc_company_created() from public, anon, authenticated;
create trigger zz_doc_company_created after insert on public.companies for each row execute function private.doc_company_created();
select private.doc_seed_company(c.id) from public.companies c;

commit;
`;
}

export function allDocuments(columns) { return [...MANDATORY_TEXT, ...ADDITIONAL_TEXT, ...ANALYSIS_TEXT].flatMap(t => parseCatalogue(t, columns)); }

async function main() {
  const arg = name => { const i = process.argv.indexOf(name); return i < 0 ? null : process.argv[i + 1]; };
  const template = arg("--template"); if (!template) throw new Error("--template <migrated PGlite tar.gz> is required");
  const db = new PGlite({ extensions: { pgcrypto, pg_trgm, uuid_ossp }, loadDataDir: new Blob([readFileSync(template)]) });
  await db.exec('set search_path = "$user", public, extensions');
  const { rows } = await db.query("select to_regclass('public.doc_types') is not null ready");
  if (!rows[0].ready) await db.exec(readFileSync(CORE, "utf8"));
  const { columns, problems } = await measureSources(db);
  const anchorOf = async name => new Map((await db.query(`select key, anchor from private.${name}()`)).rows.map(r => [r.key, r.anchor]));
  const gateAnchors = await anchorOf("doc_gate_catalog"), triggerAnchors = await anchorOf("doc_trigger_catalog");
  await db.close();
  if (problems.length) throw new Error(`Sources do not match the schema:\n${problems.join("\n")}`);
  const docs = allDocuments(columns), byCode = new Map(docs.map(d => [d.code, d]));
  const misfits = [...Object.entries(GATES).flatMap(([gate, codes]) => codes.filter(c => byCode.get(c)?.anchor !== gateAnchors.get(gate)).map(c => `gate ${gate}: ${c}`)),
    ...docs.filter(d => d.trigger && triggerAnchors.get(d.trigger) !== d.anchor).map(d => `trigger ${d.trigger}: ${d.code}`)];
  if (misfits.length) throw new Error(`These documents are for another kind of record:\n${misfits.join("\n")}`);
  const sql = catalogueSql(columns, docs), cols = `${JSON.stringify(columns)}\n`;
  if (process.argv.includes("--write")) { writeFileSync(MIGRATION, sql); writeFileSync(COLUMNS, cols); }
  else if (process.argv.includes("--check")) for (const [file, text] of [[MIGRATION, sql], [COLUMNS, cols]]) if (!existsSync(file) || readFileSync(file, "utf8") !== text) throw new Error(`${file.pathname} is out of date. Run with --write.`);
  console.log(`${docs.length} documents, ${DATASETS.length} datasets, ${LISTS.length} lists, ${ANCHORS.length} record types; migration ${Math.round(sql.length / 1024)} KB`);
}
if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replaceAll("\\", "/").split("/").pop())) await main();
