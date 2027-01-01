import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const load = async (contents) => {
  const { outputFiles } = await build({ stdin: { contents, resolveDir: root, loader: "ts" }, bundle: true, write: false, format: "esm", platform: "node", tsconfig: `${root}/tsconfig.json` });
  return import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString("base64")}`);
};
const lib = await load(`export { searchQrEntities } from "./lib/qr/entities"; export { loadInventoryItems } from "./lib/inventory/all-items"; export { databaseReturnTo } from "./lib/preferences/workspace-preferences";`);

const text = (v) => String(v ?? "").toLowerCase();
function database(tables, replyCap = 1000) {
  return { from(table) {
    let rows = [...(tables[table] ?? [])], range = null;
    const q = {
      select: () => q, order: () => q, limit: (n) => { rows = rows.slice(0, n); return q; },
      eq: (k, v) => { rows = rows.filter((r) => r[k] === v); return q; },
      in: (k, v) => { rows = rows.filter((r) => v.includes(r[k])); return q; },
      not: (k) => { rows = rows.filter((r) => r[k] !== null); return q; },
      ilike: (k, v) => { rows = rows.filter((r) => text(r[k]).includes(text(v.slice(1, -1)))); return q; },
      range: (from, to) => { range = [from, to]; return q; },
      then: (done, fail) => Promise.resolve({ data: (range ? rows.slice(range[0], range[1] + 1) : rows).slice(0, replyCap), error: null }).then(done, fail),
    };
    return q;
  } };
}
const id = (n) => `aa000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

test("a stock batch without a bundle number is found by its full record ID and never shown as blank", async () => {
  const db = database({ profile_stock_batches: [{ id: id(1), company_id: "c", bundle_number: null }, { id: id(2), company_id: "c", bundle_number: "B-7" }, { id: id(3), company_id: "other", bundle_number: null }] });
  assert.deepEqual(await lib.searchQrEntities(db, "inventory_batch", "", "c"), [{ id: id(2), label: "B-7" }]);
  assert.deepEqual(await lib.searchQrEntities(db, "inventory_batch", ` ${id(1)} `, "c"), [{ id: id(1), label: "No number, Ref 00000001" }]);
  assert.deepEqual(await lib.searchQrEntities(db, "inventory_batch", id(3), "c"), [], "another company's record is not offered");
});

test("maintenance schedules name their machine and can be searched by it", async () => {
  const db = database({
    machines: [{ id: id(10), company_id: "c", machine_name: "Press 1450 T" }],
    maintenance_schedules: [
      { id: id(1), company_id: "c", maintenance_type: "preventive", machine_id: id(10), next_due_date: "2027-01-05" },
      { id: id(2), company_id: "c", maintenance_type: "preventive", machine_id: "Aging oven 2", next_due_date: "2027-01-05" },
    ],
  });
  const all = await lib.searchQrEntities(db, "maintenance", "", "c");
  assert.match(all[0].label, /^Press 1450 T, preventive, due 0?5 Jan 2027$/);
  assert.match(all[1].label, /^Aging oven 2, preventive, due 0?5 Jan 2027$/);
  assert.deepEqual((await lib.searchQrEntities(db, "maintenance", "1450", "c")).map((row) => row.id), [id(1)]);
  assert.deepEqual((await lib.searchQrEntities(db, "maintenance", "oven", "c")).map((row) => row.id), [id(2)]);
  assert.equal((await lib.searchQrEntities(db, "maintenance", "preventive", "c")).length, 2);
});

test("the inventory overview reads every item past the 1,000-row reply limit", async () => {
  const items = Array.from({ length: 2345 }, (_, n) => ({ id: id(n), company_id: "c", current_stock: 2345 - n }));
  const read = await lib.loadInventoryItems(database({ inventory_items: items }), "c");
  assert.equal(read.length, 2345);
  assert.equal(Math.min(...read.map((row) => row.current_stock)), 1);
});

test("Back returns to the filtered list it came from and to nowhere else", () => {
  assert.equal(lib.databaseReturnTo("/production/database?status=planned&page=2", "/production"), "/production/database?status=planned&page=2");
  for (const bad of [null, undefined, ["/production/database"], "/orders/database", "//evil.example/production/database", "https://evil.example", "/production/../login"])
    assert.equal(lib.databaseReturnTo(bad, "/production"), "/production");
});
