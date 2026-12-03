import { roundMoney, roundHalfUp } from "./pcda/rounding.ts";
import { parseFixedUnsigned } from "./fixed-amount.ts";

/** Energy is a conversion cost. A missing production basis has no per-kg
 * figure; zero consumption at an observed positive output is a real zero. */
export function energyCostPerKg(totalCost: number, productionKg: number): number | null {
  if (!Number.isFinite(totalCost) || !Number.isFinite(productionKg) || totalCost < 0 || productionKg <= 0) return null;
  const paise = parseFixedUnsigned(String(totalCost), 2);
  const hundredths = parseFixedUnsigned(String(productionKg), 2);
  if (paise !== null && hundredths !== null && hundredths > 0) {
    const kg = BigInt(hundredths);
    return Number((BigInt(paise) * BigInt(10_000) + kg / BigInt(2)) / kg) / 10_000;
  }
  const value = totalCost / productionKg;
  return Number.isFinite(value) ? roundHalfUp(value, 4) : null;
}

export function calculateEnergyCost(consumption: number, ratePerUnit: number, productionKg: number) {
  if ([consumption, ratePerUnit, productionKg].some(value => !Number.isFinite(value) || value < 0)) return null;
  const totalCost = roundMoney(consumption * ratePerUnit);
  if (!Number.isFinite(totalCost)) return null;
  return { totalCost, costPerKg: energyCostPerKg(totalCost, productionKg) };
}

/** Preview the fixed-decimal storage contract used by the meter entry command. */
export function calculateEnergyMeterAmounts(opening: number, closing: number, rate: number, production: number) {
  const [start, end, paisePerUnit, hundredthsKg] = [opening, closing, rate, production]
    .map(value => parseFixedUnsigned(String(value), 2));
  if (start === null || end === null || paisePerUnit === null || hundredthsKg === null || end < start ||
    end > 999_999_999_999 || hundredthsKg > 999_999_999_999 || paisePerUnit > 9_999_999_999) return null;
  const consumed = end - start;
  const paise = (BigInt(consumed) * BigInt(paisePerUnit) + BigInt(50)) / BigInt(100);
  if (paise > BigInt(999_999_999_999)) return null;
  const totalCost = Number(paise) / 100;
  const costPerKg = energyCostPerKg(totalCost, hundredthsKg / 100);
  if (costPerKg !== null && costPerKg > 9_999.9999) return null;
  return { consumption: consumed / 100, totalCost, costPerKg };
}
