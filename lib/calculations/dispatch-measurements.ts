import { roundQuantity, roundWeight } from "./pcda/rounding.ts";

type BundleMeasurements = {
  bundle_number: string;
  number_of_pieces: number;
  net_length_m: number;
  gross_weight_kg: number;
  tare_weight_kg: number;
};

export function measureDispatchBundle<T extends BundleMeasurements>(bundle: T) {
  const gross = roundWeight(Number(bundle.gross_weight_kg));
  const tare = roundWeight(Number(bundle.tare_weight_kg));
  const pieces = Number(bundle.number_of_pieces);
  const metres = roundQuantity(Number(bundle.net_length_m));
  if (!Number.isFinite(gross) || !Number.isFinite(tare) || gross <= tare || tare < 0) {
    throw new Error(`Bundle ${bundle.bundle_number} gross weight must be greater than its non-negative tare weight.`);
  }
  if (!Number.isSafeInteger(pieces) || pieces <= 0) {
    throw new Error(`Bundle ${bundle.bundle_number} needs its actual positive piece count.`);
  }
  if (!Number.isFinite(metres) || metres <= 0) {
    throw new Error(`Bundle ${bundle.bundle_number} needs its actual positive length in metres.`);
  }
  return {
    ...bundle, number_of_pieces: pieces, net_length_m: metres, gross_weight_kg: gross,
    tare_weight_kg: tare, net_weight_kg: roundWeight(gross - tare),
  };
}

export function summarizeDispatchBundles(bundles: readonly BundleMeasurements[]) {
  let grossUnits = 0, tareUnits = 0, metreUnits = 0, pieces = 0;
  for (const input of bundles) {
    const row = measureDispatchBundle(input);
    grossUnits += Math.round(row.gross_weight_kg * 1000);
    tareUnits += Math.round(row.tare_weight_kg * 1000);
    metreUnits += Math.round(row.net_length_m * 1000);
    pieces += row.number_of_pieces;
    if (![grossUnits, tareUnits, metreUnits, pieces].every(Number.isSafeInteger)) {
      throw new Error("Bundle totals exceed the supported measurement range.");
    }
  }
  return { gross: grossUnits / 1000, tare: tareUnits / 1000, net: (grossUnits - tareUnits) / 1000, metres: metreUnits / 1000, pieces };
}
