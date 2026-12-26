import assert from "node:assert/strict";
import test from "node:test";
import fc from "fast-check";
import { calculateReceiptAllocation } from "../lib/calculations/receipt-allocation.ts";
import { reconcileInvoiceSettlement } from "../lib/financials/receivables.ts";
import { packLine } from "../lib/calculations/bundle-packing.ts";
import { calculateFoundryFurnaceMix, calculateRequiredBilletCount, calculateBilletWeightKg } from "../lib/calculations/foundry.ts";
import { planBilletInput, reconcileProcessMass } from "../lib/calculations/production-performance.ts";
import { margin, marginPercent, perKg } from "../lib/calculations/costing.ts";
import { sellingPriceFromMargin, marginToMarkup } from "../lib/calculations/quote.ts";

// Phase 19 (§54): property-based tests of the quantity, costing and money invariants the lifecycle depends on.
// Every property runs on generated inputs, not on a hand-picked example. Money is checked in exact paise and kg in
// grams, because a rounding drift of one paisa or one gram compounds over a year of transactions.
const RUNS = { numRuns: 400 };
const paiseToText = (p) => `${Math.trunc(p / 100)}.${String(p % 100).padStart(2, "0")}`;
const grams = (kg) => Math.round(kg * 1000);
// Rounded to two decimals: at most half a unit away, plus what a floating-point number of that size cannot hold.
const isRounded = (value, exact) => Math.abs(value - exact) <= 0.005 + 1e-9 + Math.abs(exact) * 4 * Number.EPSILON;

test("P19 §54 money: a receipt is split into invoice allocations and on-account money with no paisa lost or created", () => {
  fc.assert(fc.property(fc.integer({ min: 1, max: 10_000_000_00 }), fc.array(fc.integer({ min: 0, max: 5_000_000_00 }), { maxLength: 8 }), (received, parts) => {
    const entries = Object.fromEntries(parts.map((p, n) => [`inv-${n}`, paiseToText(p)]));
    const r = calculateReceiptAllocation(paiseToText(received), entries);
    const asked = parts.reduce((s, p) => s + p, 0);
    if (asked > received) { assert.equal(r.success, false); return; }
    assert.equal(r.success, true);
    assert.equal(Math.round(r.allocated * 100) + Math.round(r.onAccount * 100), received, "allocated + on account = received");
    assert.equal(Math.round(r.allocated * 100), asked);
    assert.equal(r.allocations.length, parts.filter((p) => p > 0).length, "zero lines are not posted");
    assert.ok(r.allocations.every((a) => a.amount > 0));
  }), RUNS);
  for (const bad of ["0", "-5", "1.234", "abc", ""]) assert.equal(calculateReceiptAllocation(bad, {}).success, false, bad);
});

const payment = fc.record({
  amount: fc.integer({ min: 1, max: 2_000_000_00 }).map((p) => p / 100),
  payment_status: fc.constantFrom("PAID", "PENDING", "FAILED", "REVERSED"),
  payment_type: fc.constantFrom("RECEIPT", "REFUND"),
  payment_method: fc.constantFrom("bank_transfer", "upi", "cheque", "credit_note"),
});
const creditNote = fc.record({ grand_total: fc.integer({ min: 1, max: 1_000_000_00 }).map((p) => p / 100), status: fc.constantFrom("issued", "draft", "cancelled", "reversed") });

test("P19 §54 money: an invoice's balance and the customer's credit always reconcile to the paisa, in any order", () => {
  fc.assert(fc.property(fc.integer({ min: 0, max: 5_000_000_00 }), fc.array(payment, { maxLength: 6 }), fc.array(creditNote, { maxLength: 3 }), (totalPaise, payments, notes) => {
    const ps = payments.map((p, n) => ({ id: `p${n}`, payment_date: `2026-12-${String(n + 1).padStart(2, "0")}`, reference_number: null, ...p }));
    const cs = notes.map((c, n) => ({ id: `c${n}`, credit_date: "2026-12-10", credit_note_number: `CN-${n}`, dispatch_id: null, ...c }));
    const r = reconcileInvoiceSettlement({ grand_total: totalPaise / 100 }, ps, cs);
    const p = (v) => Math.round(v * 100);
    assert.ok(r.balance >= 0 && r.customerCreditDue >= 0);
    assert.ok(r.balance === 0 || r.customerCreditDue === 0, "never both owed and in credit");
    assert.equal(p(r.balance) - p(r.customerCreditDue), totalPaise - p(r.netReceipts) - p(r.creditNotes), "balance − credit = total − receipts − credit notes");
    // Only posted payments and issued credit notes move the balance.
    const posted = ps.filter((x) => x.payment_status === "PAID");
    const expectedNet = posted.reduce((s, x) => s + (x.payment_type === "REFUND" ? -1 : 1) * Math.round(x.amount * 100), 0);
    assert.equal(p(r.netReceipts), expectedNet);
    assert.equal(p(r.creditNotes), cs.filter((c) => c.status === "issued").reduce((s, c) => s + Math.round(c.grand_total * 100), 0));
    // Order does not matter.
    const again = reconcileInvoiceSettlement({ grand_total: totalPaise / 100 }, [...ps].reverse(), [...cs].reverse());
    assert.equal(again.balance, r.balance); assert.equal(again.customerCreditDue, r.customerCreditDue);
  }), RUNS);
});

test("P19 §54 quantity: bundling conserves every piece and keeps each bundle within its limits", () => {
  const limit = fc.option(fc.integer({ min: 1, max: 400 }), { nil: null });
  fc.assert(fc.property(fc.integer({ min: 1, max: 20_000 }), fc.integer({ min: 500, max: 7_500 }), fc.integer({ min: 50, max: 6_000 }), limit, fc.option(fc.integer({ min: 20, max: 3_000 }), { nil: null }), limit,
    (pieces, lengthMm, gramsPerM, maxPieces, maxBundleKg, profilePerBundle) => {
      const line = packLine({ pieces, lengthM: lengthMm / 1000, kgPerM: gramsPerM / 1000, maxBundleKg, maxPieces, profilePerBundle });
      if (line.perBundle === null) { assert.equal(line.bundles, null); assert.ok(maxPieces === null && maxBundleKg === null && profilePerBundle === null); return; }
      assert.ok(line.perBundle >= 1);
      assert.equal((line.bundles - 1) * line.perBundle + line.lastBundlePieces, pieces, "pieces are conserved");
      assert.ok(line.lastBundlePieces >= 1 && line.lastBundlePieces <= line.perBundle);
      if (maxPieces !== null) assert.ok(line.perBundle <= maxPieces || line.heavyPiece);
      if (profilePerBundle !== null) assert.ok(line.perBundle <= profilePerBundle || line.heavyPiece);
      if (maxBundleKg !== null && !line.heavyPiece) assert.ok(line.perBundle * line.pieceKg <= maxBundleKg + 1e-9, "no bundle over the weight limit");
      if (line.heavyPiece) assert.equal(line.perBundle, 1, "a piece heavier than the limit ships alone, flagged");
    }), RUNS);
});

test("P19 §54 quantity: furnace charge splits exactly into scrap and external metal, and covers the billets", () => {
  fc.assert(fc.property(fc.integer({ min: 1, max: 50_000_000 }), fc.integer({ min: 50, max: 100 }), fc.integer({ min: 0, max: 100 }), (billetGrams, efficiency, scrapPct) => {
    const billetKg = billetGrams / 1000;
    const mix = calculateFoundryFurnaceMix(billetKg, efficiency, scrapPct);
    assert.equal(grams(mix.scrapAluminiumKg) + grams(mix.externalAluminiumKg), grams(mix.requiredFurnaceChargeKg), "scrap + external = charge, to the gram");
    assert.ok(mix.requiredFurnaceChargeKg + 0.0005 >= billetKg, "the charge is never less than the billets it makes");
    assert.ok(mix.scrapAluminiumKg >= 0 && mix.externalAluminiumKg >= 0);
  }), RUNS);
  assert.throws(() => calculateFoundryFurnaceMix(100, 80, 60, 30), /total 100%/);
});

test("P19 §54 quantity: planned billets always cover the planned input, and by no more than one billet", () => {
  fc.assert(fc.property(fc.integer({ min: 1, max: 100_000_000 }), fc.integer({ min: 100, max: 10_000 }), fc.integer({ min: 1_000, max: 200_000 }), (goodGrams, recoveryBp, billetGrams) => {
    const plan = planBilletInput({ goodOutputKg: goodGrams / 1000, recoveryPercent: recoveryBp / 100, billetWeightKg: billetGrams / 1000 });
    assert.equal(plan.ok, true);
    const exactInput = (goodGrams / 1000) / (recoveryBp / 10_000);
    assert.ok(plan.billetCount * (billetGrams / 1000) + 1e-6 >= exactInput, "enough billets");
    assert.ok((plan.billetCount - 1) * (billetGrams / 1000) < exactInput + 1e-6, "not a billet more than needed");
    assert.ok(Math.abs(plan.plannedInputKg - exactInput) <= 0.0005 + 1e-9);
  }), RUNS);
  for (const bad of [{ goodOutputKg: 0, recoveryPercent: 80 }, { goodOutputKg: 10, recoveryPercent: 0 }, { goodOutputKg: 10, recoveryPercent: 101 }, { goodOutputKg: "x", recoveryPercent: 80 }])
    assert.equal(planBilletInput(bad).ok, false);
  fc.assert(fc.property(fc.integer({ min: 1, max: 10_000_000 }), fc.integer({ min: 1, max: 100 }), fc.integer({ min: 50, max: 2_000 }), fc.integer({ min: 100, max: 1_500 }), (reqGrams, eff, lengthMm, diaMm) => {
    const billet = calculateBilletWeightKg(lengthMm, diaMm);
    fc.pre(billet > 0);
    const count = calculateRequiredBilletCount(reqGrams / 1000, billet, eff);
    assert.ok(count * billet * (eff / 100) + 1e-6 >= reqGrams / 1000, "billet count covers the requirement after efficiency");
  }), RUNS);
  // Counterexample fast-check found: 1 g needed against a 7.4 t billet was planned as zero billets.
  assert.equal(calculateRequiredBilletCount(0.001, calculateBilletWeightKg(1943, 1341), 27), 1);
  assert.equal(planBilletInput({ goodOutputKg: 0.001, recoveryPercent: 50, billetWeightKg: 5000 }).billetCount, 1);
});

test("P19 §54 quantity: the process mass balance accounts for every gram as output, scrap, other or a visible difference", () => {
  const kg = fc.integer({ min: 0, max: 50_000_000 }).map((g) => g / 1000);
  fc.assert(fc.property(fc.integer({ min: 1, max: 50_000_000 }).map((g) => g / 1000), kg, kg, fc.array(kg, { maxLength: 3 }), (input, good, scrap, others) => {
    const m = reconcileProcessMass({ inputKg: input, goodOutputKg: good, scrapKg: scrap, otherClassified: others.map((k, n) => ({ label: `Other ${n}`, kg: k })) });
    assert.notEqual(m.status, "not_captured");
    assert.equal(grams(m.accountedKg) + grams(m.differenceKg), grams(input), "input = accounted + difference");
    assert.equal(grams(m.accountedKg), grams(good) + grams(scrap) + others.reduce((s, k) => s + grams(k), 0));
    assert.equal(m.status, m.differenceKg === 0 ? "balanced" : m.differenceKg > 0 ? "unaccounted" : "over_accounted");
    assert.equal(m.withinTolerance, Math.abs(m.differenceKg) <= m.toleranceKg);
  }), RUNS);
  assert.equal(reconcileProcessMass({ inputKg: null, goodOutputKg: 1, scrapKg: 0 }).status, "not_captured", "missing input is never a zero");
  assert.equal(reconcileProcessMass({ inputKg: 10, goodOutputKg: 9, scrapKg: null }).status, "not_captured");
});

test("P19 §54 costing: margin, margin % and per-kg figures agree with each other, and unknown never becomes zero", () => {
  fc.assert(fc.property(fc.integer({ min: 1, max: 10_000_000_00 }), fc.integer({ min: 0, max: 10_000_000_00 }), fc.integer({ min: 1, max: 100_000_000 }), (revPaise, costPaise, kgGrams) => {
    const revenue = revPaise / 100, cost = costPaise / 100, kgs = kgGrams / 1000;
    assert.equal(Math.round(margin(revenue, cost) * 100), revPaise - costPaise);
    const pct = marginPercent(revenue, cost);
    assert.ok(isRounded(pct, (revPaise - costPaise) * 100 / revPaise));
    const rate = perKg(revenue, kgs);
    assert.ok(isRounded(rate, revenue / kgs));
  }), { ...RUNS, examples: [[73165503, 0, 16]] });
  for (const missing of [null, undefined, "", "n/a"]) {
    assert.equal(margin(missing, 10), null); assert.equal(marginPercent(100, missing), null); assert.equal(perKg(100, missing), null);
  }
  assert.equal(perKg(100, 0), null, "no per-kg figure without kg");
  assert.equal(marginPercent(0, 10), null, "no margin % without revenue");
});

test("P19 §54 costing: a price set from a target margin earns that margin, and the markup is consistent", () => {
  fc.assert(fc.property(fc.integer({ min: 100, max: 10_000_000_00 }), fc.integer({ min: 0, max: 9_000 }), (costPaise, marginBp) => {
    const cost = costPaise / 100, target = marginBp / 100;
    const price = sellingPriceFromMargin(cost, target);
    assert.ok(price >= cost);
    // The price is rounded to the paisa, so the margin earned may differ by up to half a paisa of the price.
    const paisaPercent = 0.005 * 100 / price;
    assert.ok(Math.abs(marginPercent(price, cost) - target) <= paisaPercent + 0.01, `price ${price} for margin ${target}`);
    const markup = marginToMarkup(target);
    assert.ok(Math.abs(cost * (1 + markup / 100) - price) <= 0.005 + cost * 0.000001 + 1e-9);
  }), RUNS);
  assert.equal(sellingPriceFromMargin(100, 100), 0, "a 100% margin has no price");
  assert.equal(marginToMarkup(100), null);
});
