// FS-39: a register's address becomes a saved view the database accepts.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { globSync } from "node:fs";
import test from "node:test";
import { registerPageKey, savedViewQuery } from "../lib/data/register-views.ts";
import { SAVED_VIEW_QUERY, pageKey } from "../lib/autopilot-batch8/commands.ts";

test("every register address gives a distinct key and a query the database accepts", () => {
  const paths = globSync("app/(dashboard)/**/database/page.tsx").map(file => "/" + file.replaceAll("\\", "/").replace("app/(dashboard)/", "").replace("/page.tsx", ""));
  assert.ok(paths.length > 40);
  const keys = paths.map(registerPageKey);
  for (const key of keys) assert.ok(pageKey.safeParse(key).success, key);
  assert.equal(new Set(keys).size, keys.length);
  assert.equal(registerPageKey("/"), "register");
  const query = savedViewQuery(new URLSearchParams("page=4&q=Shree (Rajkot)*!&status=&view=open&q=दो"));
  assert.match(query, SAVED_VIEW_QUERY);
  const back = new URLSearchParams(query);
  assert.deepEqual([back.get("page"), back.getAll("q"), back.has("status"), back.get("view")], [null, ["Shree (Rajkot)*!", "दो"], false, "open"]);
});

test("every register offers saved views, columns and export", () => {
  // A register page draws its own table or hands over to one component; whichever draws the table must carry the tools.
  const tools = /<RegisterTools|<RegisterTable views|<TableColumnPreferences/;
  const components = globSync("components/**/*.tsx").map(file => readFileSync(file, "utf8"));
  const missing = [];
  for (const file of globSync("app/(dashboard)/**/database/page.tsx")) {
    const page = readFileSync(file, "utf8");
    if (tools.test(page)) continue;
    const drawn = [...page.matchAll(/<([A-Z][A-Za-z]+)/g)].map(match => match[1]).some(name => components.some(source => {
      const start = source.search(new RegExp(`export function ${name}\\b`));
      if (start < 0) return false;
      const next = source.indexOf("\nexport function ", start + 1);
      return tools.test(source.slice(start, next < 0 ? undefined : next));
    }));
    if (!drawn) missing.push(file);
  }
  assert.deepEqual(missing, []);
});
