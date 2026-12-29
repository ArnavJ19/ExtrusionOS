import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { replayMigrationChain } from "../scripts/lib/migration-chain-replay.mjs";

// When two foreign keys join the same two tables, a query that embeds one in the other must name the key.
// Otherwise the API answers "more than one relationship was found" and the page shows no data.
const source = ["app", "components", "lib"].flatMap((folder) => readdirSync(folder, { recursive: true }).map((file) => `${folder}/${String(file).replaceAll("\\", "/")}`))
  .filter((file) => /\.tsx?$/.test(file));

function embeds(table, select, found) {
  const parts = [""];
  let depth = 0;
  for (const letter of select) {
    if (letter === "(") depth += 1;
    if (letter === ")") depth -= 1;
    if (letter === "," && depth === 0) parts.push(""); else parts[parts.length - 1] += letter;
  }
  for (const part of parts) {
    const match = /^\s*(?:\w+\s*:\s*)?(\w+)((?:!\w+)*)\s*\(([\s\S]*)\)\s*$/.exec(part);
    if (!match) continue;
    found.push({ from: table, to: match[1], hint: match[2].split("!").find((part) => part && part !== "inner" && part !== "left") });
    embeds(match[1], match[3], found);
  }
  return found;
}

test("every embedded record names its link when the database has more than one", async () => {
  const { db, failures } = await replayMigrationChain();
  try {
    assert.deepEqual(failures, []);
    const { rows } = await db.query(`select a.relname a, b.relname b, count(*)::int n from pg_constraint c join pg_class a on a.oid=c.conrelid join pg_class b on b.oid=c.confrelid
      where c.contype='f' and c.connamespace='public'::regnamespace group by 1,2`);
    const links = new Map(rows.map((row) => [`${row.a} ${row.b}`, row.n]));
    // A name after "!" must be a real foreign key, or the column that holds it.
    const hints = new Set((await db.query(`select c.conname n from pg_constraint c where c.contype='f' and c.connamespace='public'::regnamespace
      union select a.attname from pg_constraint c join pg_attribute a on a.attrelid=c.conrelid and a.attnum=any(c.conkey) where c.contype='f' and c.connamespace='public'::regnamespace`)).rows.map((row) => row.n));
    const count = (from, to) => (links.get(`${from} ${to}`) ?? 0) + (from === to ? 0 : links.get(`${to} ${from}`) ?? 0);
    const unclear = [];
    let read = 0;
    for (const file of source) {
      const text = readFileSync(file, "utf8");
      const selects = [...text.matchAll(/\.from\("(\w+)"\)\s*\.select\(\s*(["`])([^"`]*)\2/g)].map((m) => [m[1], m[3]])
        .concat([...text.matchAll(/table: "(\w+)",(?:(?!table: )[\s\S]){0,400}?joins: "([^"]*)"/g)].map((m) => [m[1], m[2]]));
      for (const [table, select] of selects) {
        read += 1;
        for (const link of embeds(table, select, [])) {
          if (!link.hint && count(link.from, link.to) > 1) unclear.push(`${file}: ${link.from} -> ${link.to}`);
          if (link.hint && !hints.has(link.hint)) unclear.push(`${file}: ${link.from} -> ${link.to} names ${link.hint}, which is no link or column`);
        }
      }
    }
    assert.ok(read > 500, `only ${read} queries were read`);
    assert.deepEqual(unclear, []);
  } finally { await db.close(); }
});
