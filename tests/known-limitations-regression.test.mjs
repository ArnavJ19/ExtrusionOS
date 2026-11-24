import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { calculateEnergyMeterAmounts } from "../lib/calculations/energy-cost.ts";
import { energyCommandInput } from "../lib/validations/energy.ts";

const repoRoot = process.cwd();
const automationPage = readFileSync(join(repoRoot, "app/(dashboard)/automation/page.tsx"), "utf8");
const whatsappPage = readFileSync(join(repoRoot, "app/(dashboard)/communications/whatsapp/page.tsx"), "utf8");

test("Automation exposes scheduled job monitoring while the legacy editor stays retired", () => {
  assert.match(automationPage, /<JobsPanel/);
  assert.match(automationPage, /Legacy rule builder is unavailable/);
  assert.doesNotMatch(automationPage, /AutomationClient/);
});

test("WhatsApp campaign registry labels saved triggers as paused", () => {
  assert.match(whatsappPage, /Campaign Registry/);
  assert.match(whatsappPage, /campaign execution is not enabled/i);
  assert.match(whatsappPage, /Save Paused Trigger/);
  assert.doesNotMatch(whatsappPage, /Automated Campaigns/);
});

test("energy inputs and preview honor the meter precision and exact half-paise results", () => {
  const command = { command: "record_reading", request: "fb3695cc-e022-422d-9e63-c408502f5dd3",
    source: { kind: "new", name: "Press meter", energy_type: "electricity", unit: "kWh" },
    machine: "Press 2", reading_date: "2026-11-19", opening: 0.2, closing: 0.7, rate: 2.01, production_kg: 4 };
  assert.equal(energyCommandInput.safeParse(command).success, true);
  for (const invalid of [{ closing: 0.1 }, { production_kg: -1 }, { rate: 1 / 3 }, { opening: Infinity }, { total_cost: 1 }]) {
    assert.equal(energyCommandInput.safeParse({ ...command, ...invalid }).success, false);
  }
  assert.deepEqual(calculateEnergyMeterAmounts(0.2, 0.7, 2.01, 4),
    { consumption: 0.5, totalCost: 1.01, costPerKg: 0.2525 });
  assert.deepEqual(calculateEnergyMeterAmounts(1, 1, 6, 0), { consumption: 0, totalCost: 0, costPerKg: null });
  assert.equal(calculateEnergyMeterAmounts(1, 2, 1.001, 1), null);
});
