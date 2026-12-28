// FS-133: the one way a screen turns two numbers into a percentage. Screens display these; they do not divide themselves.
// A missing or zero whole has no share (null), so "not known" is never shown as 0%.
import { roundHalfUp } from "./pcda/rounding.ts";

type Maybe = number | string | null | undefined;
const read = (value: Maybe) => {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
};

/** part / whole x 100, rounded half up to `digits` places. */
export function sharePercent(part: Maybe, whole: Maybe, digits = 0): number | null {
  const a = read(part), b = read(whole);
  return a === null || b === null || b <= 0 ? null : roundHalfUp(a * 100 / b, digits);
}

/** The same share held between 0 and 100, for a progress bar. An unknown share draws an empty bar. */
export function barPercent(part: Maybe, whole: Maybe, minimum = 0): number {
  const a = read(part), b = read(whole);
  return a === null || b === null || b <= 0 ? minimum : Math.min(100, Math.max(minimum, a * 100 / b));
}

/** The average of several shares, each counting equally; a group with no records counts as nothing done. */
export function averageSharePercent(groups: { part: number; whole: number }[]): number | null {
  return groups.length ? roundHalfUp(groups.reduce((sum, group) => sum + (group.whole > 0 ? group.part / group.whole : 0), 0) * 100 / groups.length) : null;
}
