import { parseFixedUnsigned } from "./fixed-amount.ts";

const largestAmount = 999_999_999_999;

export function maintenanceChargePaise(value: string) {
  const paise = parseFixedUnsigned(value.trim() || "0", 2, true);
  return paise !== null && paise <= largestAmount ? paise : null;
}

export function maintenanceSpareThousandths(value: string) {
  const thousandths = parseFixedUnsigned(value.trim() || "0", 3);
  return thousandths !== null && thousandths <= largestAmount ? thousandths : null;
}

export function maintenanceSpareAmount(quantity: string, rate: number): number | null {
  const thousandths = maintenanceSpareThousandths(quantity);
  const paisePerUnit = maintenanceChargePaise(String(rate));
  if (thousandths === null || paisePerUnit === null) return null;
  const paise = (BigInt(thousandths) * BigInt(paisePerUnit) + BigInt(500)) / BigInt(1000);
  return paise <= BigInt(largestAmount) ? Number(paise) / 100 : null;
}
