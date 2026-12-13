import assert from "node:assert/strict";
import { test } from "node:test";
import { checksum, compareChecksums } from "../scripts/check-migration-checksums.mjs";
import { argumentType, classifyStatement, functionSignature, splitSqlStatements, writtenTables } from "../scripts/lib/sql-statements.mjs";

test("statements split only at top-level semicolons", () => {
  const source = `-- a comment; not a statement
create function public.f(a int) returns int language plpgsql as $$ begin return a; end $$;
/* block; comment */ insert into public.t values ('a;b');
do $body$ begin perform 1; end $body$;`;
  const statements = splitSqlStatements(source);
  assert.equal(statements.length, 3);
  assert.match(statements[0], /return a; end/);
  assert.match(statements[1], /'a;b'/);
});

test("function signatures keep types and drop names, modes and defaults", () => {
  assert.equal(argumentType("p_id uuid"), "uuid");
  assert.equal(argumentType("in p_note text default null"), "text");
  assert.equal(argumentType("p_at timestamp with time zone"), "timestamp with time zone");
  assert.equal(argumentType("uuid"), "uuid");
  assert.equal(functionSignature("p_a numeric(14,3), p_b jsonb = '{}'::jsonb"), "numeric(14,3),jsonb");
});

test("DDL events are classified with schema-qualified names", () => {
  const fn = classifyStatement("create or replace function private.x(p uuid) returns void language plpgsql security definer set search_path = '' as $$ begin insert into public.audit_logs default values; end $$");
  assert.deepEqual([fn.kind, fn.name, fn.signature, fn.language, fn.securityDefiner], ["create_function", "private.x", "uuid", "plpgsql", true]);
  const trigger = classifyStatement("create trigger t1 after insert or update of status on public.orders for each row execute function private.y()");
  assert.deepEqual([trigger.kind, trigger.table, trigger.timing, trigger.events, trigger.for_each ?? trigger.forEach, trigger.function],
    ["create_trigger", "public.orders", "after", ["insert", "update of status"], "row", "private.y"]);
  assert.deepEqual(classifyStatement("drop trigger if exists t1 on orders"), { kind: "drop_trigger", name: "t1", table: "public.orders" });
});

test("writer detection ignores row-lock and upsert clauses", () => {
  const body = "select * from public.orders for update of o; insert into public.tasks(a) values(1) on conflict (a) do update set a=1; delete from private.q where true; update stock_movements set x=1";
  const tables = writtenTables(body);
  assert.deepEqual([...tables.keys()].sort(), ["private.q", "public.stock_movements", "public.tasks"]);
});

test("migration checksums ignore line endings and flag changed, removed and new files", () => {
  assert.equal(checksum("select 1;\r\nselect 2;\r\n"), checksum("select 1;\nselect 2;\n"));
  assert.deepEqual(compareChecksums({ a: "1", b: "2", c: "3" }, { a: "1", b: "9", d: "4" }),
    { changed: ["b"], removed: ["c"], unrecorded: ["d"] });
});
