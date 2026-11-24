import { readDispatchManifest, type DispatchBundleDraft, type DispatchPreparationSource } from "./preparation";
import { summarizeDispatchBundles } from "../calculations/dispatch-measurements.ts";
import { roundQuantity, roundWeight } from "../calculations/pcda/rounding.ts";

export type DispatchOrderBalance = {
  orderId: string; orderLabel: string;
  ordered: { pieces: number; metres: number }; shipped: { pieces: number; metres: number };
};

export function projectOrderRemainder(balance: DispatchOrderBalance, load: { pieces: number; metres: number }) {
  return {
    pieces: balance.ordered.pieces - balance.shipped.pieces - load.pieces,
    metres: (Math.round(balance.ordered.metres * 1000) - Math.round(balance.shipped.metres * 1000) - Math.round(load.metres * 1000)) / 1000,
  };
}

export function buildDispatchReview(sources: DispatchPreparationSource[], companyId: string, orderId: string, rows: DispatchBundleDraft[]) {
  const bundles = readDispatchManifest(sources, companyId, orderId, rows);
  const totals = summarizeDispatchBundles(bundles);
  const balances = sources.filter((source) => bundles.some((row) => row.source_line_id === source.id)).map((source) => {
    const used = summarizeDispatchBundles(bundles.filter(row => row.source_line_id === source.id));
    return { id: source.id, label: `${source.profileLabel} / ${source.sourceLabel}`, kg: roundWeight(source.availableWeightKg - used.net),
      pieces: source.availablePieces - used.pieces, metres: roundQuantity(source.availableLengthM - used.metres) };
  });
  return { bundles, totals, balances };
}
