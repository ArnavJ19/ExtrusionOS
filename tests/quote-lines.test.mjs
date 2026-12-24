import test from "node:test";
import assert from "node:assert/strict";
import { applyCostingToAllLines, nextQuoteLine } from "../lib/forms/quote-lines.ts";

const defaults = { profile_id: "", quantity_pieces: 1, length_per_piece_m: 5.8, finishing_type: "mill_finish", finishing_charge_type: "per_kg", finishing_charge: 0,
  billet_rate_per_kg: 0, conversion_charge_per_kg: 30, scrap_allowance_percent: 0, expected_recovery_percent: 100, margin_percent: 10, minimum_margin_percent: 8,
  die_charge: 0, packing_charge: 5, transport_charge: 0, other_charges: 0, sales_price_override: null, minimum_billing_weight_kg: 0 };
const filled = { ...defaults, profile_id: "a", quantity_pieces: 100, length_per_piece_m: 6, finishing_type: "anodizing", finishing_charge: 40, billet_rate_per_kg: 250,
  conversion_charge_per_kg: 35, margin_percent: 14, die_charge: 9000, packing_charge: 700, sales_price_override: 5000, minimum_billing_weight_kg: 50 };

test("a new item keeps length, finish and rates of the one above but none of its own charges", () => {
  assert.deepEqual(nextQuoteLine(defaults), defaults);
  const next = nextQuoteLine(defaults, filled);
  assert.deepEqual([next.length_per_piece_m, next.finishing_type, next.finishing_charge, next.billet_rate_per_kg, next.conversion_charge_per_kg, next.margin_percent], [6, "anodizing", 40, 250, 35, 14]);
  assert.deepEqual([next.profile_id, next.quantity_pieces, next.die_charge, next.packing_charge, next.sales_price_override, next.minimum_billing_weight_kg], ["", 1, 0, 5, null, 0]);
});

test("one item's costing reaches every item, and its finish charge only those with the same finish", () => {
  const mill = { ...defaults, profile_id: "b", die_charge: 100, sales_price_override: 80 }, anodized = { ...mill, finishing_type: "anodizing", finishing_charge: 1 };
  const [first, second, third] = applyCostingToAllLines([filled, mill, anodized], 0);
  assert.equal(first, filled);
  assert.deepEqual([second.billet_rate_per_kg, second.margin_percent, second.finishing_charge, second.die_charge, second.sales_price_override, second.quantity_pieces], [250, 14, 0, 100, 80, 1]);
  assert.equal(third.finishing_charge, 40);
  assert.deepEqual(applyCostingToAllLines([mill], 4), [mill]);
});
