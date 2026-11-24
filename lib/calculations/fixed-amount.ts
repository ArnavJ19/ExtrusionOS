/** Parse a nonnegative decimal as whole minor units without a floating-point tie. */
export function parseFixedUnsigned(value: string, decimals: number, roundFraction = false): number | null {
  const text = value.trim();
  if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(text)) return null;
  const [whole, fraction = ""] = text.split(".");
  if (!roundFraction && /[1-9]/.test(fraction.slice(decimals))) return null;
  const units = Number(whole) * 10 ** decimals + Number(fraction.padEnd(decimals, "0").slice(0, decimals));
  const result = units + (roundFraction && Number(fraction[decimals]) >= 5 ? 1 : 0);
  return Number.isSafeInteger(result) ? result : null;
}
