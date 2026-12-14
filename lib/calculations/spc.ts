// AP-052: control-chart rules for one characteristic. The database (private.ap8_spc_chart) is authoritative for alarms;
// this mirror draws the chart and is compared with the database in tests. Limits come only from the approved plan.
// Phase 8 §26: capability is returned only when it means something (see capabilityGate).

export type SpcLimits = { nominal: number | null; lower: number | null; upper: number | null };
export type SpcRule = "outside_limits" | "run_of_seven";

/** Readings a capability figure needs before it is shown. */
export const CAPABILITY_MIN_READINGS = 25;
/** d2 for a moving range of two, and the individuals-chart factor 3/d2. */
const D2 = 1.128, E2 = 2.66;

/** Centre line: the plan's nominal, else the middle of its limits, else the one limit there is. */
export function spcCenter(limits: SpcLimits): number | null {
  if (limits.nominal !== null) return limits.nominal;
  if (limits.lower !== null && limits.upper !== null) return (limits.lower + limits.upper) / 2;
  return limits.lower ?? limits.upper;
}

export function outsideLimits(value: number, limits: SpcLimits) {
  return (limits.lower !== null && value < limits.lower) || (limits.upper !== null && value > limits.upper);
}

/**
 * Individuals-chart control limits (mean ± 2.66 × average moving range) and capability.
 * Cp/Cpk use the within sigma (MR̄/1.128), Pp/Ppk the overall sample sigma. All four stay null unless there are at least
 * 25 readings, both specification limits, some variation, and no reading outside the control limits; `note` says why.
 */
export function capabilityGate(points: number[], limits: SpcLimits) {
  const n = points.length;
  const mean = n ? points.reduce((a, b) => a + b, 0) / n : null;
  const sigma = n >= 2 && mean !== null ? Math.sqrt(points.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1)) : null;
  const mr = n >= 2 ? points.slice(1).reduce((a, v, i) => a + Math.abs(v - points[i]), 0) / (n - 1) : null;
  const controlUpper = mean !== null && mr !== null ? mean + E2 * mr : null;
  const controlLower = mean !== null && mr !== null ? mean - E2 * mr : null;
  const beyondControl = controlUpper === null || controlLower === null ? 0 : points.filter((v) => v > controlUpper || v < controlLower).length;
  const none = { cp: null, cpk: null, pp: null, ppk: null };
  let note: string;
  let figures: { cp: number | null; cpk: number | null; pp: number | null; ppk: number | null } = none;
  if (limits.lower === null || limits.upper === null) note = "Capability needs both specification limits on the inspection plan.";
  else if (n < CAPABILITY_MIN_READINGS) note = `Capability needs at least ${CAPABILITY_MIN_READINGS} readings; this chart has ${n}.`;
  else if (!mr || !sigma) note = "Every reading is the same value; check the measurement resolution before judging capability.";
  else if (beyondControl > 0) note = `${beyondControl} reading(s) fall outside the control limits: the process is not stable, so capability is not stated.`;
  else {
    const within = mr / D2, m = mean as number;
    figures = {
      cp: (limits.upper - limits.lower) / (6 * within), cpk: Math.min(limits.upper - m, m - limits.lower) / (3 * within),
      pp: (limits.upper - limits.lower) / (6 * sigma), ppk: Math.min(limits.upper - m, m - limits.lower) / (3 * sigma),
    };
    note = "Assumes the readings are independent and roughly normal; it does not check the measurement system.";
  }
  return { mean, sigma, controlUpper, controlLower, beyondControl, ...figures, note };
}

/** Readings in time order (oldest first). Uses the last 50, as the chart shows. */
export function evaluateSpc(values: number[], limits: SpcLimits) {
  const points = values.filter(Number.isFinite).slice(-50);
  const center = spcCenter(limits);
  const rules: SpcRule[] = [];
  const last = points.at(-1);
  if (last !== undefined && outsideLimits(last, limits)) rules.push("outside_limits");
  if (center !== null && points.length >= 7) {
    const run = points.slice(-7);
    if (run.every(v => v > center) || run.every(v => v < center)) rules.push("run_of_seven");
  }
  const capability = capabilityGate(points, limits);
  return { center, rules, count: points.length, ...capability };
}

/** Y range for drawing: the limits and every point, with a margin. */
export function spcScale(values: number[], limits: SpcLimits) {
  const all = [...values, limits.lower, limits.upper, limits.nominal].filter((v): v is number => v !== null && Number.isFinite(v));
  if (!all.length) return { min: 0, max: 1 };
  let min = Math.min(...all), max = Math.max(...all);
  if (min === max) { min -= 1; max += 1; }
  const pad = (max - min) * 0.12;
  return { min: min - pad, max: max + pad };
}
