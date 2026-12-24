// Fast entry for quotation lines: a new line continues from the one above it, and one line's costing can fill the rest.
// Charges fixed per line (die, packing, transport, other), overrides and the minimum billing weight are never copied.
const costingFields = ["scrap_allowance_percent", "expected_recovery_percent", "billet_rate_per_kg", "conversion_charge_per_kg", "margin_percent", "minimum_margin_percent"] as const;
const finishFields = ["finishing_charge_type", "finishing_charge"] as const;

type Line = Record<string, unknown>;

function pick(line: Line, fields: readonly string[]) {
  return Object.fromEntries(fields.filter((field) => line[field] !== undefined).map((field) => [field, line[field]]));
}

/** A blank line with the company defaults, carrying the length, finish and rates of the line above it. */
export function nextQuoteLine<T extends object>(defaults: T, previous?: T): T {
  return previous ? { ...defaults, ...pick(previous as Line, ["length_per_piece_m", "finishing_type", ...finishFields, ...costingFields]) } : { ...defaults };
}

/** Copies the rates, recovery and margins of one line to every other line. A finish charge only reaches lines with the same finish. */
export function applyCostingToAllLines<T extends object>(lines: T[], index: number): T[] {
  const source = lines[index] as Line | undefined;
  if (!source) return lines;
  return lines.map((line, lineIndex) => lineIndex === index ? line : {
    ...line, ...pick(source, costingFields), ...((line as Line).finishing_type === source.finishing_type ? pick(source, finishFields) : {}),
  });
}
