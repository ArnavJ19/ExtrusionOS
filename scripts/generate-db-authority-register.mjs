// Builds the database authority register for the current migration chain.
//
// Current state comes from the real catalog: the whole chain (schema.sql, rls.sql,
// supabase/migrations/* in filename order) is replayed into a disposable in-memory
// PGlite database and pg_proc / pg_trigger / pg_class are read back. That includes
// objects created through dynamic SQL, which a text scan cannot see. Definition
// history (which migrations created or replaced a function or trigger by name) comes
// from a static scan of the migration text. No hosted database is contacted.
//
// Each function carries a fingerprint of its body, so two replays that build different
// code (for example a CRLF checkout where a text patch silently does not apply) differ
// in the register. trigger-order.md lists, for the tables with the most triggers, the
// order PostgreSQL fires them in (by name within one timing and event).
//
//   node scripts/generate-db-authority-register.mjs          write the register and trigger-order.md
//   node scripts/generate-db-authority-register.mjs --check  exit 1 if either is stale
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { baselineFiles, migrationFiles, replayMigrationChain } from "./lib/migration-chain-replay.mjs";
import { classifyStatement, splitSqlStatements, writtenTables } from "./lib/sql-statements.mjs";

const supabase = new URL("../supabase/", import.meta.url);
const output = new URL("../docs/final-development/db-authority-register.json", import.meta.url);
const triggerOrderOutput = new URL("../docs/final-development/trigger-order.md", import.meta.url);
export const bodyFingerprint = body => createHash("sha256").update((body ?? "").replace(/\r/g, ""), "utf8").digest("hex").slice(0, 16);

/** Static history: migrations that create/replace each function and trigger name. */
export function definitionHistory(sources) {
  const functions = new Map();
  const triggers = new Map();
  const push = (map, key, file) => { const list = map.get(key) ?? []; if (list.at(-1) !== file) list.push(file); map.set(key, list); };
  for (const [file, source] of sources) {
    for (const statement of splitSqlStatements(source)) {
      const event = classifyStatement(statement);
      if (event?.kind === "create_function") push(functions, event.name, file);
      if (event?.kind === "create_trigger") push(triggers, `${event.table}:${event.name}`, file);
    }
  }
  return { functions, triggers };
}

export async function readCatalog(db) {
  const rows = async (sql) => (await db.query(sql)).rows;
  const functions = await rows(`
    select n.nspname as schema, p.proname as name, pg_get_function_identity_arguments(p.oid) as signature,
      l.lanname as language, p.prosecdef as security_definer, p.prosrc as body,
      has_function_privilege('authenticated', p.oid, 'execute') as authenticated_execute,
      has_function_privilege('anon', p.oid, 'execute') as anon_execute
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace join pg_language l on l.oid = p.prolang
    where n.nspname in ('public','private') and p.prokind in ('f','p')
      and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')
    order by 1, 2, 3`);
  const triggers = await rows(`
    select n.nspname || '.' || c.relname as "table", t.tgname as name, pg_get_triggerdef(t.oid) as definition,
      fn.nspname || '.' || f.proname as function, t.tgenabled <> 'D' as enabled
    from pg_trigger t join pg_class c on c.oid = t.tgrelid join pg_namespace n on n.oid = c.relnamespace
    join pg_proc f on f.oid = t.tgfoid join pg_namespace fn on fn.oid = f.pronamespace
    where not t.tgisinternal and n.nspname in ('public','private')
    order by 1, 2`);
  const tables = await rows(`
    select n.nspname || '.' || c.relname as name, c.relrowsecurity as rls_enabled,
      (select count(*)::int from pg_policy pol where pol.polrelid = c.oid) as policies
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname in ('public','private') and c.relkind in ('r','p') order by 1`);
  return { functions, triggers, tables };
}

function timingAndEvents(definition) {
  const m = /\b(BEFORE|AFTER|INSTEAD OF)\s+([\s\S]+?)\s+ON\s/i.exec(definition);
  return { timing: m?.[1].toLowerCase() ?? null, events: m ? m[2].toLowerCase().split(/\s+or\s+/) : [],
    for_each: /FOR EACH ROW/i.test(definition) ? "row" : "statement" };
}

export function buildRegister(catalog, history) {
  const functions = catalog.functions.map(fn => {
    const name = `${fn.schema}.${fn.name}`;
    const defined = history.functions.get(name) ?? [];
    return { name, signature: fn.signature, language: fn.language, security_definer: fn.security_definer,
      authenticated_execute: fn.authenticated_execute, anon_execute: fn.anon_execute, body: bodyFingerprint(fn.body),
      definitions: defined.length, created_in: defined[0] ?? "dynamic SQL or baseline", current_in: defined.at(-1) ?? null };
  });
  const triggers = catalog.triggers.map(t => {
    const defined = history.triggers.get(`${t.table}:${t.name}`) ?? [];
    return { table: t.table, name: t.name, ...timingAndEvents(t.definition), function: t.function, enabled: t.enabled,
      created_in: defined[0] ?? "dynamic SQL or baseline", current_in: defined.at(-1) ?? null };
  });
  const writers = new Map();
  for (const fn of catalog.functions) {
    for (const [table, verbs] of writtenTables(fn.body ?? "")) {
      if (!writers.has(table)) writers.set(table, []);
      writers.get(table).push({ function: `${fn.schema}.${fn.name}(${fn.signature})`, verbs: [...verbs].sort() });
    }
  }
  const tables = catalog.tables.map(t => ({ name: t.name, rls_enabled: t.rls_enabled, policies: t.policies,
    triggers: triggers.filter(x => x.table === t.name).length,
    writers: (writers.get(t.name) ?? []).sort((a, b) => a.function.localeCompare(b.function)) }));
  const summary = {
    functions: functions.length,
    security_definer_functions: functions.filter(f => f.security_definer).length,
    security_definer_callable_by_authenticated: functions.filter(f => f.security_definer && f.authenticated_execute).length,
    security_definer_callable_by_anon: functions.filter(f => f.security_definer && f.anon_execute).length,
    functions_defined_more_than_once: functions.filter(f => f.definitions > 1).length,
    triggers: triggers.length,
    disabled_triggers: triggers.filter(t => !t.enabled).length,
    tables: tables.length,
    public_tables_without_rls: tables.filter(t => t.name.startsWith("public.") && !t.rls_enabled).length,
    tables_with_more_than_5_writer_functions: tables.filter(t => t.writers.length > 5).length,
  };
  return { generated_from: "PGlite replay of supabase/schema.sql, rls.sql and supabase/migrations/*.sql; history from migration text",
    migrations: migrationFiles().length, summary, functions, triggers, tables };
}

/** Firing order for tables with at least `minimum` triggers: PostgreSQL runs same-event triggers by name. */
export function triggerOrder(register, minimum = 10) {
  const byTable = new Map();
  for (const t of register.triggers) byTable.set(t.table, [...(byTable.get(t.table) ?? []), t]);
  const tables = [...byTable].filter(([, list]) => list.length >= minimum).sort((a, b) => b[1].length - a[1].length || (a[0] < b[0] ? -1 : 1));
  const lines = ["# Trigger firing order", "",
    "Generated by `npm run db:authority` from the replayed migration chain; checked in CI. Do not edit by hand.", "",
    "PostgreSQL fires row triggers of the same timing and event in name order (byte order: `a_` before `z_`, `zz_` after `z_`).",
    "A new trigger's name decides where it runs relative to existing guards. Read the table's list before naming one.", ""];
  for (const [table, list] of tables) {
    lines.push(`## ${table} (${list.length})`, "", "| Order | Timing | Event | Trigger | Function | Current definition |", "| --- | --- | --- | --- | --- | --- |");
    for (const timing of ["before", "after", "instead of"]) {
      for (const event of ["insert", "update", "delete", "truncate"]) {
        const firing = list.filter(t => t.timing === timing && t.events.some(e => e === event || e.startsWith(`${event} of`)))
          .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
        firing.forEach((t, i) => lines.push(`| ${i + 1} | ${timing} | ${t.events.find(e => e === event || e.startsWith(`${event} of`))} | \`${t.name}\` | \`${t.function}\` | ${t.current_in ?? t.created_in} |`));
      }
    }
    lines.push("");
  }
  return `${lines.join("\n")}`;
}

/** One JSON value per line keeps diffs reviewable when a migration changes one object. */
export function serialize(register) {
  const lines = ["{"];
  const scalarKeys = ["generated_from", "migrations", "summary"];
  for (const key of scalarKeys) lines.push(`${JSON.stringify(key)}: ${JSON.stringify(register[key])},`);
  const lists = ["functions", "triggers", "tables"];
  lists.forEach((key, index) => {
    lines.push(`${JSON.stringify(key)}: [`);
    register[key].forEach((item, i) => lines.push(`${JSON.stringify(item)}${i < register[key].length - 1 ? "," : ""}`));
    lines.push(`]${index < lists.length - 1 ? "," : ""}`);
  });
  lines.push("}");
  return `${lines.join("\n")}\n`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const replay = await replayMigrationChain({ syntheticCompanies: false, testTemplate: null });
  if (replay.failures.length) throw Error(`Migration replay failed: ${JSON.stringify(replay.failures).slice(0, 2000)}`);
  const sources = [...baselineFiles, ...migrationFiles().map(f => `migrations/${f}`)].map(file => [file, readFileSync(new URL(file, supabase), "utf8")]);
  const register = buildRegister(await readCatalog(replay.db), definitionHistory(sources));
  await replay.db.close();
  const text = serialize(register);
  const order = triggerOrder(register);
  if (process.argv.includes("--check")) {
    const read = file => existsSync(file) ? readFileSync(file, "utf8").replace(/\r\n/g, "\n") : "";
    if (read(output) !== text || read(triggerOrderOutput) !== order) {
      console.error("docs/final-development/db-authority-register.json or trigger-order.md is stale. Run: npm run db:authority");
      process.exit(1);
    }
    console.log("Database authority register is current.");
  } else {
    writeFileSync(output, text);
    writeFileSync(triggerOrderOutput, order);
    console.log(JSON.stringify(register.summary));
  }
}
