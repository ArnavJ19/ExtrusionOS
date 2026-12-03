/**
 * PCDA Rounding Functions
 *
 * Half-up rounding applied to the FINAL returned value only (Req 4.11).
 * - Weight and quantity: 3 decimal places
 * - Percentage and monetary: 2 decimal places
 *
 * Uses exponential notation shift to avoid floating-point multiplication errors
 * that plague naive `Math.round(x * factor) / factor` approaches.
 *
 * Rounding is idempotent: applying it to an already-rounded value returns unchanged.
 */

/**
 * True half-up rounding using exponential notation to avoid floating-point
 * representation errors. For example, 1.005 rounded to 2 dp correctly yields 1.01.
 */
export function roundHalfUp(value: number, decimals = 0): number {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 12) throw new RangeError("Rounding precision must be between 0 and 12");
  if (!Number.isFinite(value)) return value;
  // Shift the decimal using exponential notation string conversion,
  // which avoids precision loss from multiplying by a power of 10.
  const [coefficient, exponent = "0"] = Math.abs(value).toString().split("e");
  const shifted = Number(`${coefficient}e${Number(exponent) + decimals}`);
  if (!Number.isFinite(shifted)) return value;
  const rounded = Math.round(shifted);
  const [result, resultExponent = "0"] = rounded.toString().split("e");
  const magnitude = Number(`${result}e${Number(resultExponent) - decimals}`);
  return magnitude === 0 ? 0 : Math.sign(value) * magnitude;
}

/** Round weight values to 3 decimal places (half-up) */
export function roundWeight(value: number): number {
  return roundHalfUp(value, 3);
}

/** Round quantity values to 3 decimal places (half-up) */
export function roundQuantity(value: number): number {
  return roundHalfUp(value, 3);
}

/** Round percentage values to 2 decimal places (half-up) */
export function roundPercent(value: number): number {
  return roundHalfUp(value, 2);
}

/** Round monetary values to 2 decimal places (half-up) */
export function roundMoney(value: number): number {
  return roundHalfUp(value, 2);
}
