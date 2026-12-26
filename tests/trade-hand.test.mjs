import assert from "node:assert/strict"; import test from "node:test";
import { placeFits, placesFor, planPutaway } from "../lib/trade/putaway.ts";
import { DRAFT_DAYS, draftKey, dropDraft, keepDraft, readDraft } from "../lib/trade/drafts.ts";
import { floorJobs } from "../lib/trade/floor.ts";

const bin = (code, more = {}) => ({ id: code, site_id: "s", code, kind: "bin", purpose: "storage", status: "active", stores_stock: true, frozen: false, capacity_bundles: 2, capacity_kg: null, max_length_mm: null, only_finish: null, only_product: null, bundles: 0, kg: 0, products: null, ...more });
const lot = (id, sku = "A", more = {}) => ({ id, site_id: "s", sku, finish: "Mill", length_mm: 5000, kg: 100, location_id: null, ...more });

test("OU-AF1 a plan never fills a rack beyond its limit, counting the bundles it placed itself", () => {
  const plan = planPutaway([lot("1"), lot("2"), lot("3"), lot("4"), lot("5")], [bin("R1", { bundles: 1, products: "A" }), bin("R2")]);
  assert.deepEqual(plan, { 1: "R1", 2: "R2", 3: "R2", 4: "", 5: "" });
  assert.deepEqual(planPutaway([lot("1", "A", { kg: 600 }), lot("2", "A", { kg: 600 })], [bin("R1", { capacity_bundles: null, capacity_kg: 1000 })]), { 1: "R1", 2: "" });
});
test("OU-AF2 a section stays together: its own rack, then where it lies, then an empty place", () => {
  const places = [bin("R1", { bundles: 1, products: "B" }), bin("R2"), bin("R10", { bundles: 1, products: "A" }), bin("R3", { only_product: "C" })];
  assert.deepEqual(planPutaway([lot("1", "A"), lot("2", "C"), lot("3", "D"), lot("4", "E")], places), { 1: "R10", 2: "R3", 3: "R2", 4: "R1" });
});
test("OU-AF3 closed, frozen, foreign, too short and wrong-finish places are never offered", () => {
  const l = lot("1"), at = { bundles: 0, kg: 0 }; assert.equal(placeFits(l, bin("R"), at), true);
  for (const x of [{ site_id: "t" }, { status: "hold" }, { frozen: true }, { stores_stock: false }, { purpose: "scrap" }, { kind: "zone" }, { max_length_mm: 4999 }, { only_finish: "Black" }, { only_product: "Z" }, { id: "here" }]) assert.equal(placeFits({ ...l, location_id: "here" }, bin("R", x), at), false, JSON.stringify(x));
  assert.equal(placeFits(l, bin("R", { only_finish: " mill " }), at), true);
  const two = [lot("1"), lot("2")], one = [bin("R1", { capacity_bundles: 1 }), bin("R2")]; assert.deepEqual(placesFor(two[1], two, one, { 1: "R1", 2: "" }).map(p => p.id), ["R2"]);
});
test("OU-AF4 an unfinished paper belongs to one person, dealer and kind, and is gone after a week", () => {
  const m = new Map(), store = { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: k => m.delete(k) }, key = draftKey("u", "p", "counter"), at = new Date("2030-01-01T10:00:00Z"); assert.notEqual(key, draftKey("u", "q", "counter")); assert.notEqual(key, draftKey("v", "p", "counter")); assert.notEqual(key, draftKey("u", "p", "order"));
  keepDraft(key, { lines: [1] }, at, store); assert.deepEqual(readDraft(key, at, store).body, { lines: [1] }); assert.equal(readDraft(key, new Date(+at + (DRAFT_DAYS * 24 + 1) * 36e5), store), null); assert.equal(m.size, 0);
  keepDraft(key, { lines: [1] }, at, store); dropDraft(key, store); assert.equal(readDraft(key, at, store), null); m.set(key, "not json"); assert.equal(readDraft(key, at, store), null); assert.doesNotThrow(() => keepDraft(key, 1, at, { setItem() { throw new Error("full"); } }));
});
test("OU-AF5 a sign-out removes the unfinished papers from a shared device", async () => {
  const m = new Map([[draftKey("u", "p", "counter"), "{}"], ["eos-floor-cache:x", "1"], ["theme", "light"]]); globalThis.localStorage = { get length() { return m.size; }, key: n => [...m.keys()][n] ?? null, getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: k => m.delete(k) };
  const { readFileSync } = await import("node:fs"), rule = new RegExp(/\/(\^\([^/]+)\/\.test\(k\)/.exec(readFileSync("lib/floor/device.ts", "utf8"))[1]); assert.deepEqual([...m.keys()].filter(k => rule.test(k)), [draftKey("u", "p", "counter"), "eos-floor-cache:x"]); delete globalThis.localStorage;
});
test("OU-AF6 floor mode opens the page that puts all bundles away", () => { assert.equal(floorJobs(() => true).find(j => j.key === "racks").href, "/ims/putaway"); assert.ok(!floorJobs(c => c === "view").some(j => j.key === "racks")); });
