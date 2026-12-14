import { z } from "zod";
import { roundHalfUp } from "../calculations/pcda/rounding.ts";

/** The execution record of one production job (§21), assembled from existing evidence by mes_command('job.record'). */
const n = z.coerce.number();
const nn = n.nullable();
export const jobRecordSchema = z.object({
  job: z.object({ id: z.string(), job_number: z.string().nullable(), status: z.string(), planned_date: z.string().nullable(), shift: z.string().nullable(),
    operator_name: z.string().nullable(), completed_at: z.string().nullable(), drawing_revision: z.string().nullable(), approved_drawing_revision_id: z.string().nullable() }),
  order: z.object({ id: z.string(), order_number: z.string().nullable() }).nullable(),
  lines: z.array(z.object({ order_item_id: z.string().nullable(), planned_kg: nn, actual_kg: nn, actual_pieces: nn })),
  profile: z.object({ id: z.string(), code: z.string().nullable(), name: z.string().nullable(), alloy: z.string().nullable(), temper: z.string().nullable() }).nullable(),
  machine: z.object({ id: z.string(), name: z.string().nullable() }).nullable(),
  die: z.object({ id: z.string(), die_number: z.string().nullable() }).nullable(),
  billets: z.object({ issued: n, kg: nn, heats: z.array(z.string()), outsourced: n }),
  pushes: z.object({ count: n, voided: n, first_at: z.string().nullable(), last_at: z.string().nullable(), operators: n, billet_diameters_mm: z.array(n) }),
  measurements: z.object({ count: n, breakthrough_bar_avg: nn, ram_speed_mm_s_avg: nn, butt_kg: nn, runout_m: nn }),
  segments: z.object({ count: n, started_at: z.string().nullable(), ended_at: z.string().nullable(), open: n }),
  recipe: z.object({ revision: z.object({ id: z.string(), revision: n, settings: z.record(z.string(), z.unknown()), limits: z.record(z.string(), z.unknown()).nullable(),
    quench_requirement: z.string().nullable() }).nullable(), actuals: z.record(z.string(), z.unknown()).nullable(), scope_mismatches: z.array(z.string()) }),
  downtime: z.object({ minutes: n, open: n, by_reason: z.record(z.string(), n) }),
  output: z.object({ input_billet_kg: nn, actual_kg: nn, good_kg: nn, rejected_kg: nn, rework_kg: nn, pieces: nn, meters: nn }),
  scrap: z.object({ recoverable_kg: n, irrecoverable_kg: n, lines: n }),
  corrections: z.array(z.object({ at: z.string(), reason: z.string().nullable(), prior_kg: nn, corrected_kg: nn })),
  rework: z.object({ count: n, approved_kg: nn, rejected_kg: nn }),
  quality: z.object({ inspections: n, statuses: z.record(z.string(), n), final_qc: z.object({ records: n, accepted_kg: nn, rejected_kg: nn }), device_tests: n }),
  handoffs: z.object({ finishing: n, packaging: n, stock_batches: n }),
  status_history: z.array(z.object({ at: z.string(), from: z.string().nullable(), to: z.string().nullable(), reason: z.string().nullable() })),
});
export type JobRecord = z.infer<typeof jobRecordSchema>;

export type RecordGap = { element: string; detail: string };

/** What a complete record still lacks. Only completed or running jobs are expected to carry execution evidence. */
export function assessJobRecord(rec: JobRecord): { gaps: RecordGap[]; unexplained_kg: number | null } {
  const gaps: RecordGap[] = [];
  const add = (element: string, detail: string) => gaps.push({ element, detail });
  const started = ["in_progress", "completed"].includes(rec.job.status);
  const done = rec.job.status === "completed";
  if (!rec.order) add("Order", "The job is not linked to an order.");
  if (!rec.lines.length) add("Order lines", "No order line is linked to the job.");
  if (!rec.profile) add("Profile", "No profile on the job.");
  if (!rec.job.drawing_revision && !rec.job.approved_drawing_revision_id) add("Drawing revision", "No drawing revision is recorded.");
  if (!rec.profile?.alloy || !rec.profile?.temper) add("Alloy and temper", "The profile lacks an alloy or temper.");
  if (!rec.machine) add("Machine", "No press assigned.");
  if (!rec.die) add("Die", "No die assigned.");
  if (started) {
    if (!rec.job.operator_name && rec.pushes.operators === 0) add("Operator", "No operator recorded on the job or its pushes.");
    if (!rec.job.shift) add("Shift", "No shift recorded.");
    if (!rec.recipe.revision) add("Approved recipe", "No approved recipe was in force when the job started.");
    if (rec.recipe.scope_mismatches.length) add("Recipe scope", `The approved recipe is scoped to a different ${rec.recipe.scope_mismatches.join(", ")}.`);
    if (rec.billets.issued === 0) add("Billets", "No billet issue is recorded.");
    if (rec.pushes.count === 0) add("Pushes", "No push is recorded.");
    if (rec.measurements.count === 0) add("Pressure and ram speed", "No push measurement (breakthrough pressure, ram speed) is recorded.");
  }
  if (done) {
    if (!rec.recipe.actuals) add("Process conditions", "Actual temperatures, quench and settings were not recorded after the run.");
    else {
      if (typeof rec.recipe.actuals.exit_temperature_c !== "number") add("Extrusion temperature", "Exit temperature is missing from the recorded actuals.");
      if (!rec.recipe.actuals.quench_type) add("Quench method", "Quench is missing from the recorded actuals.");
    }
    if (rec.output.actual_kg === null) add("Actual weight", "No produced weight.");
    if (rec.output.pieces === null) add("Produced pieces", "No piece count.");
    if (rec.output.meters === null) add("Produced length", "No produced length.");
    if (rec.output.rejected_kg === null) add("Rejected weight", "Rejected weight is not recorded (enter 0 when none).");
    if (rec.scrap.lines === 0) add("Scrap", "No scrap line splits recoverable from irrecoverable loss.");
    if (rec.quality.inspections === 0 && rec.quality.final_qc.records === 0) add("Quality", "No inspection or final QC is recorded.");
    if (rec.handoffs.finishing + rec.handoffs.packaging + rec.handoffs.stock_batches === 0) add("Handoff", "Output has not moved to finishing, packing or stock.");
  }
  if (rec.segments.open > 0 && done) add("Run segments", "A run segment is still open on a completed job.");
  if (rec.downtime.open > 0 && done) add("Downtime", "A press stop is still open on a completed job.");

  const o = rec.output;
  const unexplained = o.input_billet_kg !== null && o.actual_kg !== null
    ? roundHalfUp(o.input_billet_kg - o.actual_kg - rec.scrap.recoverable_kg - rec.scrap.irrecoverable_kg, 3) : null;
  return { gaps, unexplained_kg: unexplained };
}
