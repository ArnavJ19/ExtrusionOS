import { z } from "zod";
import { roundHalfUp } from "../calculations/pcda/rounding.ts";

/**
 * Recipe deviation analysis (§22). Compares recorded actual settings with the approved setpoints and the approved
 * limits. A limit exists only when engineering recorded one with its source; nothing here assumes a tolerance.
 * A recommendation is made only from evidence: at least MIN_RUNS runs on each side of the comparison.
 */
export const MIN_RUNS = 3;
export const NUMERIC_SETTINGS = ["billet_temperature_c", "container_temperature_c", "die_temperature_c", "billet_length_mm",
  "ram_speed_mm_s", "exit_temperature_c", "puller_force_kn", "stretch_percent"] as const;
export const SETTING_LABEL: Record<(typeof NUMERIC_SETTINGS)[number], string> = {
  billet_temperature_c: "Billet temperature °C", container_temperature_c: "Container temperature °C", die_temperature_c: "Die temperature °C",
  billet_length_mm: "Billet length mm", ram_speed_mm_s: "Ram speed mm/s", exit_temperature_c: "Exit temperature °C",
  puller_force_kn: "Puller force kN", stretch_percent: "Stretch %",
};

const n = z.coerce.number();
const limits = z.record(z.string(), z.object({ min: n, max: n })).nullable();
export const deviationDataSchema = z.object({
  revisions: z.array(z.object({ id: z.string(), revision: n, status: z.string(), settings: z.record(z.string(), z.unknown()), limits,
    limits_source: z.string().nullable(), standard_recovery_percent: n, standard_kg_per_hour: n, applies_die_id: z.string().nullable(),
    applies_alloy: z.string().nullable(), applies_temper: z.string().nullable(), applies_billet_diameter_mm: n.nullable(),
    quench_requirement: z.string().nullable(), heat_treatment_requirement: z.string().nullable() })),
  runs: z.array(z.object({ job_id: z.string(), job_number: z.string().nullable(), revision_id: z.string().nullable(), actuals: z.record(z.string(), z.unknown()),
    recorded_at: z.string(), die_id: z.string().nullable(), recovery_percent: n.nullable(), kg_per_hour: n.nullable() })),
});
export type DeviationData = z.infer<typeof deviationDataSchema>;

export type SettingSummary = { key: (typeof NUMERIC_SETTINGS)[number]; label: string; setpoint: number | null; min: number | null; max: number | null;
  runs: number; mean_actual: number | null; mean_deviation: number | null; outside: number };
export type DeviationAnalysis = {
  revision: DeviationData["revisions"][number] | null; runs_on_revision: number; runs_without_revision: number;
  settings: SettingSummary[]; has_limits: boolean;
  inside: { runs: number; mean_recovery: number | null }; outside: { runs: number; mean_recovery: number | null };
  findings: string[];
};

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const mean = (values: number[]) => (values.length ? values.reduce((s, v) => s + v, 0) / values.length : null);
const r = (v: number | null, d = 2) => (v === null ? null : roundHalfUp(v, d));

export function analyseDeviations(data: DeviationData): DeviationAnalysis {
  const revision = data.revisions.find((x) => x.status === "approved") ?? null;
  const runs = revision ? data.runs.filter((x) => x.revision_id === revision.id) : [];
  const limitsOf = revision?.limits ?? {};
  const hasLimits = Object.keys(limitsOf).length > 0;
  const settings: SettingSummary[] = NUMERIC_SETTINGS.map((key) => {
    const setpoint = num(revision?.settings[key]);
    const actuals = runs.map((x) => num(x.actuals[key])).filter((v): v is number => v !== null);
    const lim = limitsOf[key];
    return { key, label: SETTING_LABEL[key], setpoint, min: lim?.min ?? null, max: lim?.max ?? null, runs: actuals.length,
      mean_actual: r(mean(actuals)), mean_deviation: setpoint === null ? null : r(mean(actuals.map((v) => v - setpoint))),
      outside: lim ? actuals.filter((v) => v < lim.min || v > lim.max).length : 0 };
  }).filter((s) => s.setpoint !== null || s.runs > 0);

  const outsideRun = (x: DeviationData["runs"][number]) => Object.entries(limitsOf).some(([key, lim]) => {
    const v = num(x.actuals[key]); return v !== null && (v < lim.min || v > lim.max);
  });
  const withRecovery = runs.filter((x) => x.recovery_percent !== null);
  const inside = withRecovery.filter((x) => !outsideRun(x)), outside = withRecovery.filter(outsideRun);
  const inMean = mean(inside.map((x) => x.recovery_percent!)), outMean = mean(outside.map((x) => x.recovery_percent!));

  const findings: string[] = [];
  if (!revision) findings.push("No approved recipe for this profile and press, so there is nothing to measure deviation against.");
  else {
    if (!hasLimits) findings.push("The approved recipe has no engineering limits recorded. Deviations are shown against the setpoint only; no run is called out of limits.");
    else findings.push(`Limits come from: ${revision.limits_source ?? "source not recorded"}.`);
    if (runs.length === 0) findings.push("No run has recorded actual settings under the approved revision yet.");
    for (const s of settings) if (s.outside > 0) findings.push(`${s.label}: ${s.outside} of ${s.runs} runs were outside the approved limits.`);
    if (hasLimits) {
      if (inside.length >= MIN_RUNS && outside.length >= MIN_RUNS && inMean !== null && outMean !== null) {
        const gap = r(inMean - outMean)!;
        findings.push(gap > 0
          ? `Runs inside the limits recovered ${r(inMean)}% against ${r(outMean)}% outside (${inside.length} and ${outside.length} runs): holding the limits is worth about ${gap} points of recovery.`
          : `Runs outside the limits recovered ${r(outMean)}% against ${r(inMean)}% inside (${outside.length} and ${inside.length} runs). Review the limits with engineering before changing them; this is a correlation, not a trial.`);
      } else findings.push(`Not enough runs to compare recovery inside and outside the limits (needs ${MIN_RUNS} on each side; have ${inside.length} and ${outside.length}).`);
    }
    const recoveryMean = mean(withRecovery.map((x) => x.recovery_percent!));
    if (withRecovery.length >= MIN_RUNS && recoveryMean !== null && recoveryMean < revision.standard_recovery_percent) {
      findings.push(`Average recovery on this revision is ${r(recoveryMean)}% over ${withRecovery.length} runs, below the standard ${revision.standard_recovery_percent}%.`);
    }
  }
  return { revision, runs_on_revision: runs.length, runs_without_revision: data.runs.filter((x) => x.revision_id === null).length, settings,
    has_limits: hasLimits, inside: { runs: inside.length, mean_recovery: r(inMean) }, outside: { runs: outside.length, mean_recovery: r(outMean) }, findings };
}
