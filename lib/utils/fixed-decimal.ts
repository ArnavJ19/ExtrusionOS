import { roundHalfUp } from "../calculations/pcda/rounding.ts";

// Presentation uses the same decimal tie rule as persisted PostgreSQL NUMERIC.
// Invalid data stays visibly unavailable instead of becoming a plausible zero.
export function formatFixedDecimal(value: number, decimals = 0): string {
  if (!Number.isFinite(value)) return "Unavailable";
  return roundHalfUp(value, decimals).toFixed(decimals);
}
