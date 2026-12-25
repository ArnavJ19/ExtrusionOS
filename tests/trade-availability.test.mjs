import assert from "node:assert/strict"; import test from "node:test";
import { comingQty, deliveryFor, kgPerPiece, lengthsOf, piecesFor, usualArrival } from "../lib/trade/availability.ts";
import { floorJobs } from "../lib/trade/floor.ts";

const row = (site, free, more = {}) => ({ site_id: site, site, can_sell: true, mine: true, length_mm: 5000, free, free_kg: free * 4.75, reserved: 0, reserved_kg: 0, held: 0, held_kg: 0, incoming: [], ...more }), noon = new Date("2026-06-01T06:30:00Z"), night = new Date("2026-06-01T13:30:00Z");
test("OU-Y20 ready at the person's own sale point, then at another, then a transfer", () => {
  assert.deepEqual(deliveryFor([row("A", 10), row("B", 50)], 5000, 10, noon, "A"), { kind: "now", site: "A", free: 10 }); assert.equal(deliveryFor([row("A", 10), row("B", 50)], 5000, 11, noon, "A").site, "B"); assert.equal(deliveryFor([row("A", 10)], 4000, 5, noon).kind, "short", "another length does not count");
  assert.deepEqual(deliveryFor([row("A", 10), row("Yard", 50, { can_sell: false })], 5000, 11, noon), { kind: "transfer", from: "Yard", to: "A", free: 50, by: "2026-06-01T14:30:00.000Z" });
  assert.equal(deliveryFor([row("A", 0, { length_mm: 4000 }), row("Yard", 50, { can_sell: false })], 5000, 11, noon).to, "A", "the sale point has none of this length"); assert.deepEqual(deliveryFor([row("Yard", 50, { can_sell: false })], 5000, 11, noon), { kind: "short", total: 50 }, "a dealer without a sale point");
});
test("OU-Y21 what is on its way answers with the day the quantity is complete", () => {
  const r = row("A", 5, { incoming: [{ source: "purchase", qty: 30, kg: null, on: "2026-06-09" }, { source: "transfer", qty: 10, kg: 47, on: "2026-06-02" }] }); assert.deepEqual(deliveryFor([r], 5000, 12, noon), { kind: "incoming", site: "A", qty: 15, by: "2026-06-02" }); assert.deepEqual(deliveryFor([r], 5000, 40, noon), { kind: "incoming", site: "A", qty: 45, by: "2026-06-09" }); assert.deepEqual(deliveryFor([r], 5000, 46, noon), { kind: "short", total: 5 }); assert.equal(comingQty(r), 40);
});
test("OU-Y22 usual arrival, lengths, weight and pieces", () => {
  assert.equal(usualArrival(night), "2026-06-02T06:30:00.000Z"); assert.deepEqual(lengthsOf([row("A", 5), row("A", 9, { length_mm: 4000 }), row("B", 5)]), [5000, 4000]); assert.deepEqual(lengthsOf([row("A", 5, { length_mm: null })]), [null]);
  assert.equal(kgPerPiece([row("A", 10, { free_kg: 50 })], 5000, 0.9), 5); assert.equal(kgPerPiece([row("A", 0, { free_kg: 0 })], 5000, 0.9), 4.5); assert.equal(piecesFor(200, 4.75), 42); assert.equal(piecesFor(1, 4.75), 1); assert.equal(piecesFor(10, 0), 0);
});
test("OU-Y23 floor mode shows only the jobs of the person, with what is waiting", () => {
  const as = caps => (...need) => need.some(c => caps.includes(c)), keys = (caps, w) => floorJobs(as(caps), w).map(j => j.key); assert.deepEqual(keys(["view"]), ["scan", "find", "report"]); assert.deepEqual(keys(["view", "receive", "move", "count", "pick"], { missing: 2 }), ["scan", "receive", "racks", "pick", "find", "missing", "report"]); assert.deepEqual(floorJobs(as(["view", "transfer"]), { send: 3 }).find(j => j.key === "send"), { key: "send", href: "/ims/documents?type=transfer", label: "Send stock", count: 3 });
});
