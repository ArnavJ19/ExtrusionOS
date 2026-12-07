// AP-002: shared proposal model (Detect -> Propose -> Confirm -> Learn). The database prepares proposals and re-runs
// the domain action with its own checks when a person accepts; this module validates responses and describes them.
import { z } from "zod";
import { DOCUMENT_SERIES, type DocumentSeriesKey } from "../numbering/financial-year.ts";

export const PROPOSAL_TYPES = {
  "navigation.role_layout": { label: "Role navigation", home: "/settings/navigation", noun: "navigation" },
  "period.close_month": { label: "Month close", home: "/invoices/periods", noun: "month close" },
  "series.adopt": { label: "Financial-year numbering", home: "/invoices/numbering", noun: "number series" },
  "production.expected_output": { label: "Expected output", home: "/production", noun: "job close" },
  "die.service_due": { label: "Die service", home: "/dies", noun: "die service" },
  "maintenance.pm_due": { label: "Preventive maintenance", home: "/production/floor", noun: "maintenance window" },
  "bank.receipt_match": { label: "Bank receipt", home: "/payments/bank", noun: "receipt" },
  "freight.estimate": { label: "Freight estimate", home: "/dispatches/freight", noun: "freight" },
  "billet.shortage": { label: "Billet shortage", home: "/production/billet-forecast", noun: "billet requirement" },
  "die.weight_drift": { label: "Section-weight drift", home: "/dies/weight-drift", noun: "weight review" },
  "quote.reprice": { label: "Reprice draft quotations", home: "/quotes/reprice", noun: "repricing" },
  "stock.reorder": { label: "Purchase requisition", home: "/inventory/reorder", noun: "requisition" },
  "stock.reservation": { label: "Reserve arriving stock", home: "/inventory", noun: "reservation" },
  "profile.geometry": { label: "Weight from die drawing", home: "/profiles", noun: "profile weight" }
} as const;
export type ProposalType = keyof typeof PROPOSAL_TYPES;
export const PROPOSAL_TYPE_KEYS = Object.keys(PROPOSAL_TYPES) as [ProposalType, ...ProposalType[]];

export const proposalStatusLabels = { open: "Waiting for you", accepted: "Accepted", edited: "Accepted with changes", rejected: "Rejected", stale: "Stale: facts changed", expired: "Expired" } as const;

export const proposalRowSchema = z.object({
  id: z.string().guid(), proposal_type: z.enum(PROPOSAL_TYPE_KEYS), target_key: z.string(), title: z.string(), payload: z.record(z.string(), z.unknown()),
  evidence: z.record(z.string(), z.unknown()).nullable(), versions: z.record(z.string(), z.unknown()).nullable(), rule_key: z.string(), reason: z.string(), confidence: z.number().nullable(),
  status: z.enum(["open", "accepted", "edited", "rejected", "stale", "expired"]), created_at: z.string(), expires_at: z.string(), decided_at: z.string().nullable(),
  decided_by: z.string().nullable(), edited_fields: z.array(z.string()), decision_note: z.string().nullable(), outcome: z.record(z.string(), z.unknown()).nullable(),
  editable: z.array(z.string()), can_decide: z.boolean(), stale_now: z.boolean(), job_run_id: z.string().guid().nullable()
});
export type ProposalRow = z.infer<typeof proposalRowSchema>;
export const proposalListSchema = z.object({ total_count: z.number(), page: z.number(), rows: z.array(proposalRowSchema) });
export type ProposalList = z.infer<typeof proposalListSchema>;
export const proposalDecisionSchema = z.object({
  id: z.string().guid(), state: z.enum(["accepted", "edited", "rejected", "stale", "expired", "failed"]), message: z.string().optional(),
  edited_fields: z.array(z.string()).optional(), outcome: z.unknown().optional(), repeated: z.boolean().optional()
});
export type ProposalDecision = z.infer<typeof proposalDecisionSchema>;

const note = z.string().trim().min(3, "Write at least 3 characters").max(300, "Keep the note within 300 characters").refine(value => !/[\u0000-\u001f\u007f]/.test(value), "Remove control characters");
export const decideInputSchema = z.discriminatedUnion("decision", [
  z.object({ id: z.string().guid(), decision: z.literal("accept"), note: note.optional() }).strict(),
  z.object({ id: z.string().guid(), decision: z.literal("reject"), note }).strict(),
  z.object({ id: z.string().guid(), decision: z.literal("edit"), payload: z.record(z.string(), z.unknown()), note: note.optional() }).strict()
]);
export const decideBatchInputSchema = z.object({ ids: z.array(z.string().guid()).min(1).max(50), decision: z.enum(["accept", "reject"]), note: note.optional() }).strict()
  .refine(value => value.decision === "accept" || value.note, { message: "Give a reason for rejecting", path: ["note"] });

/** Where a proposal is decided: on the record it belongs to when there is one. */
export function proposalHref(row: Pick<ProposalRow, "proposal_type" | "target_key" | "id">): string {
  const uuid = /^[0-9a-f-]{36}/.exec(row.target_key)?.[0];
  if (row.proposal_type === "production.expected_output" && uuid) return `/production/${uuid}#proposal-${row.id}`;
  if (row.proposal_type === "die.service_due" && uuid) return `/dies/${uuid}#proposal-${row.id}`;
  if (row.proposal_type === "die.weight_drift" && uuid) return `/dies/${uuid}#weight-drift`;
  if (row.proposal_type === "stock.reservation") return `/inventory#arrival-reservations`;
  if (row.proposal_type === "profile.geometry" && uuid) return `/profiles/${uuid}#drawing-geometry`;
  if (row.proposal_type === "freight.estimate") {
    const [kind, id] = row.target_key.split(":");
    if (kind === "quote") return `/quotes/${id}#freight`;
    if (kind === "loading") return `/dispatches/loading/${id}#freight`;
    if (kind === "dispatch") return `/dispatches/${id}#freight`;
  }
  return `${PROPOSAL_TYPES[row.proposal_type]?.home ?? "/dashboard"}#proposal-${row.id}`;
}

const inr = (value: unknown) => (value === null || value === undefined || value === "" ? "—" : `₹${Number(value).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
const kg = (value: unknown) => (value === null || value === undefined || value === "" ? "—" : `${Number(value).toLocaleString("en-IN", { maximumFractionDigits: 3 })} kg`);
const when = (value: unknown) => (typeof value === "string" && value ? new Date(value).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "—");

/** One line per fact the card shows under "Why". */
export function proposalWhy(row: ProposalRow): string[] {
  const evidence = (row.evidence ?? {}) as Record<string, unknown>;
  const lines = [row.reason];
  if (row.proposal_type === "die.weight_drift") {
    lines.push(`Weighed bundles average ${row.payload.actual_kgm ?? "—"} kg/m against the master ${row.payload.theoretical_kgm ?? "—"} kg/m over ${evidence.bundles_used ?? "—"} bundles.`);
    lines.push("Inspect die assigns the die shop; review master assigns you a profile review. The master weight changes only through the profile edit; issued quotations keep their snapshot.");
  }
  if (row.proposal_type === "quote.reprice") {
    lines.push(`${row.payload.quotes ?? 0} draft quotation(s), ${row.payload.lines ?? 0} line(s). Sent quotations within validity are listed, not changed.`);
    lines.push("Open the impact list for old and new rates and totals before accepting.");
  }
  if (row.proposal_type === "stock.reorder") {
    lines.push(`Stock ${evidence.stock ?? "—"} ${row.payload.unit ?? ""} is at or below the approved reorder point ${evidence.approved_min ?? "—"}.`);
    lines.push("Acceptance raises a requisition and a purchase task. No purchase order or stock is posted.");
  }
  if (row.proposal_type === "stock.reservation") {
    lines.push(`${String(row.payload.bundle ?? "Batch")}: ${evidence.available_pieces ?? "—"} piece(s) free; this line still needs ${kg(evidence.remaining_kg)}.`);
    lines.push("Acceptance reserves through the stock allocation, which rechecks quality release, length, alloy, temper, finish and the free balance at that moment.");
  }
  if (row.proposal_type === "profile.geometry") {
    lines.push(`Net section area ${evidence.net_area_mm2 ?? "—"} mm² (outer ${evidence.outer_area_mm2 ?? "—"} less ${evidence.void_count ?? 0} void(s)); density ${evidence.density_kg_m3 ?? "—"} kg/m³ from the ${evidence.density_source === "alloy_master" ? "alloy master" : "standard handbook value"}.`);
    lines.push(`Master today: ${row.payload.current_kg_per_m ?? "—"} kg/m, perimeter ${row.payload.current_perimeter_mm ?? "not recorded"} mm. The weight change is recorded through the profile specification approval.`);
  }
  if (row.proposal_type === "billet.shortage") {
    lines.push(`Free stock ${kg(evidence.free_kg)}. Need by ${String(row.payload.need_by ?? "unknown")}. Draft demand is uncertain and is not used to reduce the firm shortage.`);
    lines.push("Acceptance creates an assigned preparation task. Purchase orders and casts use their existing reviewed workflows.");
  }
  if (row.proposal_type === "navigation.role_layout") {
    lines.push(`${evidence.total_visits ?? 0} page visits by this role over ${evidence.window_days ?? 28} days (${evidence.days_observed ?? 0} days with visits).`);
  } else if (row.proposal_type === "period.close_month") {
    lines.push(`${evidence.invoices ?? 0} invoice(s) and ${evidence.payments ?? 0} receipt(s) are dated in the month. Books are closed through ${evidence.locked_through ?? "no date yet"}.`);
    if (Number(evidence.open_backdate_flags ?? 0) > 0) lines.push(`${evidence.open_backdate_flags} back-dated entr${Number(evidence.open_backdate_flags) === 1 ? "y is" : "ies are"} not yet reviewed.`);
  } else if (row.proposal_type === "series.adopt") {
    lines.push(`Next number would be ${evidence.example ?? "-"} in financial year ${evidence.fy ?? "-"}.`);
    if (evidence.gst_limit) lines.push(`GST allows at most ${evidence.gst_limit} characters in a tax document number.`);
  } else if (row.proposal_type === "production.expected_output") {
    const standard = (evidence.standard ?? {}) as Record<string, unknown>;
    lines.push(`${evidence.pushes ?? 0} push(es) used ${kg(evidence.billet_kg)} of billet (${evidence.input_basis === "linked_billets" ? `${evidence.linked_billets} linked billet(s)` : "estimated billet weights"}).`);
    if (Number(evidence.estimated_pushes ?? 0) > 0) lines.push(`${evidence.estimated_pushes} push(es) use an estimated billet weight from the standard billet length.`);
    lines.push(`Scrap standard v${standard.version ?? "?"} (${standard.scope ?? "company"}): butt ${standard.butt_length_mm ?? "—"} mm, crops ${standard.front_crop_mm ?? "—"} + ${standard.back_crop_mm ?? "—"} mm, saw kerf ${standard.saw_kerf_mm ?? "—"} mm.`);
    lines.push(`Engineering scrap: butt ${kg(row.payload.butt_kg)}, crops ${kg(row.payload.crop_kg)}, saw ${kg(row.payload.saw_kg)}, cut-off ${kg(row.payload.cutoff_kg)}.`);
    lines.push(`Cut length ${evidence.cut_m ?? "—"} m at ${evidence.kg_per_m ?? "—"} kg/m.`);
  } else if (row.proposal_type === "die.service_due") {
    lines.push(`${String(evidence.basis ?? "").replaceAll("_", " ")}: ${evidence.value ?? "—"} against an approved interval of ${evidence.warn_at ?? "—"}.`);
    if (evidence.avg_billet_kg_per_push) lines.push(`Average billet per push on this die: ${kg(evidence.avg_billet_kg_per_push)}.`);
  } else if (row.proposal_type === "maintenance.pm_due") {
    const counter = (evidence.counter ?? {}) as Record<string, unknown>;
    lines.push(`${counter.value ?? "—"} ${evidence.basis === "pushes" ? "pushes" : "running hours"} since the last completion, against an interval of ${evidence.interval ?? "—"} (${counter.percent ?? "—"}%).`);
    lines.push(evidence.window_source === "planned_block" ? "Uses the next planned maintenance window on this press." : "No planned window in the next seven days; the start of the next working day's first shift is proposed.");
    if (evidence.safety_critical) lines.push("Safety-critical: only a supervisor can dismiss it.");
  } else if (row.proposal_type === "bank.receipt_match") {
    lines.push(`Bank narration: ${String(evidence.narration ?? "—")}`);
    lines.push(`Match ${String(evidence.class ?? "")}: ${((evidence.signals as string[]) ?? []).map(signal => signal.replaceAll("_", " ")).join(", ") || "no signal"}. Open invoices total ${inr(evidence.open_total)}.`);
    for (const a of (row.payload.allocations as { invoice_number?: string; amount?: number; basis?: string }[]) ?? []) lines.push(`${a.invoice_number ?? "Invoice"}: ${inr(a.amount)} (${a.basis === "named" ? "named in the narration" : "oldest first"})`);
    if (Number(row.payload.on_account ?? 0) > 0) lines.push(`${inr(row.payload.on_account)} stays on account for the next invoice.`);
  } else if (row.proposal_type === "freight.estimate") {
    lines.push(`${kg(evidence.weight_kg)} to ${[evidence.city, evidence.state_label].filter(Boolean).join(", ") || "the customer"}; ${evidence.option_count ?? 0} active rate-card option(s).`);
    for (const o of ((row.payload.options as Array<{ transporter: string; basis: string; vehicles: number; vehicle_type: string | null; amount: number; city_card: boolean }>) ?? []).slice(0, 4)) {
      lines.push(`${o.transporter}: ${o.basis === "per_kg" ? "per kg" : `${o.vehicles} × ${o.vehicle_type}`}${o.city_card ? " (city rate)" : ""} — ${inr(o.amount)}`);
    }
    lines.push("Supplier freight rates are internal and never appear on customer documents.");
  }
  lines.push(`Rule ${row.rule_key}, prepared ${new Date(row.created_at).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })}${row.job_run_id ? " by a scheduled job" : ""}.`);
  if (row.confidence !== null) lines.push(row.proposal_type === "production.expected_output"
    ? `Confidence ${Math.round(row.confidence * 100)}% (share of pushes with a weighed or linked billet).`
    : row.proposal_type === "freight.estimate"
      ? `Confidence ${Math.round(row.confidence * 100)}% (${row.confidence >= 0.9 ? "a city rate card covers this destination" : "state-level rate card; confirm with the transporter"}).`
    : row.proposal_type === "bank.receipt_match"
      ? `Confidence ${Math.round(row.confidence * 100)}% (${row.confidence >= 0.9 ? "exact: confirmed remitter, named invoice or a person's assignment" : "likely: confirm the customer before accepting"}).`
      : `Confidence ${Math.round(row.confidence * 100)}% (share of visits these destinations cover).`);
  return lines;
}

export function proposalSummary(row: ProposalRow): string {
  if (row.proposal_type === "die.weight_drift") return `Die is ${row.payload.direction === "heavy" ? "heavier" : "lighter"} than the master by ${Math.abs(Number(row.payload.drift_percent ?? 0))}%. ${row.payload.route === "inspect_die" ? "Inspect the die." : "Review the master weight."}`;
  if (row.proposal_type === "quote.reprice") return `Reprice ${row.payload.quotes} draft quotation(s) (${row.payload.lines} line(s)) to the approved billet rate of ${String(row.payload.rate_day)}.`;
  if (row.proposal_type === "stock.reservation") return `Reserve ${row.payload.pieces} pcs (${kg(row.payload.kg)}) of ${String(row.payload.profile_code ?? "stock")} from ${String(row.payload.bundle ?? "the batch")} for ${String(row.payload.order_number)} · ${String(row.payload.customer ?? "")}.`;
  if (row.proposal_type === "profile.geometry") return `Set ${String(row.payload.profile_code)} to ${row.payload.section_weight_kg_per_m} kg/m and perimeter ${row.payload.section_perimeter_mm} mm (from ${String(row.payload.file_name ?? "the drawing")}).`;
  if (row.proposal_type === "stock.reorder") return `Raise a requisition for ${row.payload.quantity} ${String(row.payload.unit ?? "")} of ${String(row.payload.item)}, needed by ${String(row.payload.need_by)}.`;
  if (row.proposal_type === "billet.shortage") return `${kg(row.payload.quantity_kg)} of ${row.payload.alloy} / ${row.payload.diameter} inch billet, needed ${row.payload.need_by}. Prepare ${row.payload.route}.`;
  if (row.proposal_type === "navigation.role_layout") return `Main navigation for ${row.target_key.replaceAll("_", " ")}: ${((row.payload.items as string[]) ?? []).join(", ")}`;
  if (row.proposal_type === "period.close_month") return `Close ${row.payload.month as string} so entries dated in it need an approved reopen.`;
  if (row.proposal_type === "production.expected_output") {
    const bundles = row.payload.bundles as { full: number; loose: number; per_bundle: number } | null;
    return `Expected ${row.payload.good_pieces} good pieces, ${kg(row.payload.good_kg)}${bundles ? ` (${bundles.full} bundles of ${bundles.per_bundle}${bundles.loose ? ` + ${bundles.loose} loose` : ""})` : ""}.${row.payload.recovery_percent != null ? ` Recovery ${row.payload.recovery_percent}%.` : ""}`;
  }
  if (row.proposal_type === "die.service_due") return `Book ${row.payload.service_event} on ${row.payload.scheduled_for as string}.`;
  if (row.proposal_type === "maintenance.pm_due") return `Maintenance window ${when(row.payload.window_start)} to ${when(row.payload.window_end)}; press capacity is blocked for it.`;
  if (row.proposal_type === "bank.receipt_match") return `Record ${inr(row.payload.amount)} from ${String(row.payload.customer ?? "the customer")} (ref ${String(row.payload.reference ?? "—")}) against ${((row.payload.allocations as unknown[]) ?? []).length} invoice(s)${Number(row.payload.on_account ?? 0) > 0 ? ` and ${inr(row.payload.on_account)} on account` : ""}.`;
  if (row.proposal_type === "freight.estimate") return `Freight ${inr(row.payload.amount)} with ${String(row.payload.transporter ?? "the transporter")} (${row.payload.basis === "per_kg" ? "per kg" : `${row.payload.vehicles} × ${row.payload.vehicle_type}`}).`;
  const doc = row.target_key as DocumentSeriesKey;
  return `${DOCUMENT_SERIES[doc]?.label ?? row.target_key}: ${row.payload.prefix_template as string} with ${row.payload.pad_width as number}-digit running number`;
}
