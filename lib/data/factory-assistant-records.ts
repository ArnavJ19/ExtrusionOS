import { can } from "@/lib/auth/permissions";
import { factoryQuarter, interpretFactoryQuestion, orderDelayReason, type FactoryAnswer, type FactoryEvidence, type FactorySignalGroup } from "@/lib/ai/factory-assistant";
import { entityLink } from "@/lib/entities/registry";
import { formatFixedDecimal } from "@/lib/utils/fixed-decimal";
import { getBusinessDateBoundaries } from "@/lib/utils/business-date";
import { canReadHandover, handoverRecordSchema } from "@/lib/workflow/shift-handover";
import type { SessionContext } from "@/types/app";
import { customerIdentities, dieIdentities, jobRecoveryRecords, orderDispatchRecords, overdueDispatchRecords, profileSummaries, type RecordClient } from "./record-reads";

const decimal = (number: number) => formatFixedDecimal(number, 1);
const average = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
const dayMilliseconds = 86_400_000;

function evidence(type: string, id: string, label: string, detail: string): FactoryEvidence {
  const target = entityLink(type, id);
  if (!target) throw new Error("The source record link could not be verified.");
  return { href: target.href, label, detail };
}

async function rows<T>(query: PromiseLike<{ data: T | null; error: unknown }>) {
  const result = await query;
  if (result.error) throw result.error;
  return result.data;
}

export async function answerFactoryQuestion(db: RecordClient, actor: SessionContext, question: string): Promise<FactoryAnswer> {
  const intent = interpretFactoryQuestion(question);
  if (!intent) return { title: "Choose a supported question", description: "Ask which orders are late, or ask for recovery on a named die this quarter or last quarter.", evidence: [] };
  const { today } = getBusinessDateBoundaries();
  if (intent.kind === "late_orders" && can(actor.role, "read", "orders")) {
    const overdue = await overdueDispatchRecords(db, actor.companyId, today)
      .order("expected_dispatch_date").order("id").limit(12);
    if (overdue.error) throw overdue.error;
    return {
      title: "Overdue dispatch promises",
      description: `${overdue.count ?? 0} open orders are past their expected dispatch date as of ${today} IST. Up to 12 earliest promises are shown.`,
      evidence: (overdue.data ?? []).map((row) => evidence("order", row.id, row.order_number,
        `Due ${row.expected_dispatch_date} · ${orderDelayReason(row.current_stage, row.billets_short)}`)),
    };
  }
  if (intent.kind === "die_recovery" && can(actor.role, "read", "dies") && can(actor.role, "read", "production")) {
    const dieNumbers = intent.die.match(/^\d+$/) ? [intent.die, `DIE-${intent.die}`] : [intent.die];
    const matching = await dieIdentities(db, actor.companyId)
      .or(dieNumbers.map((number) => `die_number.ilike.${number.replaceAll("_", "\\_")}`).join(",")).limit(2);
    if (matching.error) throw matching.error;
    if (matching.data?.length !== 1) return {
      title: "Check the die number",
      description: matching.data?.length ? "More than one die matches. Use the full die number shown on the die record." : "No visible die matches that number.",
      evidence: [],
    };
    const die = matching.data[0];
    const window = factoryQuarter(today, intent.lastQuarter);
    const rollup = await rows(db.rpc("get_factory_die_recovery", { p_die: die.id, p_from: window.from, p_until: window.until }));
    if (!rollup || !Array.isArray(rollup.jobs)) throw new Error("Invalid recovery data.");
    const totalInput = Number(rollup.input_kg);
    const totalOutput = Number(rollup.output_kg);
    const note = totalInput > 0
      ? `${decimal(totalOutput * 100 / totalInput)}% recovery from ${rollup.jobs_count} measured jobs (${decimal(totalOutput)} kg output / ${decimal(totalInput)} kg billet input).`
      : "No completed jobs have both measured weights in this period.";
    return {
      title: `Recovery on ${die.die_number}`,
      description: `${note} Quarter starting ${window.from}. Jobs are grouped by recorded production date.`,
      evidence: [
        evidence("die", die.id, die.die_number, "Die master"),
        ...rollup.jobs.map((job: { id: string; job_number: string; planned_date: string; input_billet_weight: number; output_good_weight: number }) =>
          evidence("production_job", job.id, job.job_number, `${job.planned_date} · ${decimal(job.output_good_weight)} of ${decimal(job.input_billet_weight)} kg`)),
      ],
    };
  }
  return { title: "Permission required", description: "Your current role cannot read the records for this question.", evidence: [] };
}

async function recoverySignals(db: RecordClient, companyId: string): Promise<FactoryEvidence[]> {
  const jobs = await rows(jobRecoveryRecords(db, companyId).order("planned_date", { ascending: false }).order("id").limit(250)) ?? [];
  const byProfile = new Map<string, typeof jobs>();
  for (const job of jobs) {
    const group = byProfile.get(job.profile_id) ?? [];
    group.push(job);
    byProfile.set(job.profile_id, group);
  }
  const flagged = [...byProfile].flatMap(([profileId, [latest, ...history]]) => {
    if (history.length < 3) return [];
    const baseline = history.slice(0, 12);
    const recorded = latest.output_good_weight * 100 / latest.input_billet_weight;
    const norm = baseline.reduce((total, job) => total + Number(job.output_good_weight), 0) * 100 /
      baseline.reduce((total, job) => total + Number(job.input_billet_weight), 0);
    return Math.abs(recorded - norm) >= 8 ? [{ profileId, latest, recorded, norm, count: baseline.length }] : [];
  }).slice(0, 8);
  const profiles = flagged.length ? await rows(profileSummaries(db, companyId).in("id", flagged.map((flag) => flag.profileId))) : [];
  const codes = new Map((profiles ?? []).map((profile) => [profile.id, profile.profile_code]));
  return flagged.map(({ latest, profileId, recorded, norm, count }) => evidence("production_job", latest.id, latest.job_number,
    `${codes.get(profileId) ?? "Profile"} · ${decimal(recorded)}% recovery vs ${decimal(norm)}% over ${count} earlier measured jobs.`));
}

async function castSignals(db: RecordClient, companyId: string): Promise<FactoryEvidence[]> {
  const results = await rows(db.from("foundry_cast_results")
    .select("foundry_batch_id, charged_kg, melt_loss_kg, foundry_batches(batch_number, furnace_efficiency_percent)")
    .eq("company_id", companyId).gt("charged_kg", 0).not("melt_loss_kg", "is", null)
    .order("recorded_at", { ascending: false }).order("id").limit(60)) ?? [];
  return results.flatMap((row) => {
    const batch = row.foundry_batches as unknown as { batch_number: string; furnace_efficiency_percent: number | null } | null;
    const allowance = batch?.furnace_efficiency_percent == null ? 0 : 100 - Number(batch.furnace_efficiency_percent);
    const loss = 100 * Number(row.melt_loss_kg) / Number(row.charged_kg);
    if (!batch || allowance <= 0 || loss < allowance * 0.8) return [];
    return [evidence("foundry_batch", row.foundry_batch_id, batch.batch_number,
      `Recorded melt loss ${decimal(loss)}% against the batch's ${decimal(allowance)}% planned loss allowance.`)];
  }).slice(0, 8);
}

async function paymentSignals(db: RecordClient, companyId: string): Promise<FactoryEvidence[]> {
  const invoices = await rows(db.from("invoices").select("id, invoice_number, customer_id, due_date, paid_date")
    .eq("company_id", companyId).eq("status", "paid").eq("credited_amount", 0).is("deleted_at", null)
    .not("due_date", "is", null).not("paid_date", "is", null).order("paid_date", { ascending: false }).order("id").limit(400)) ?? [];
  const byCustomer = new Map<string, typeof invoices>();
  for (const invoice of invoices) {
    const group = byCustomer.get(invoice.customer_id) ?? [];
    group.push(invoice);
    byCustomer.set(invoice.customer_id, group);
  }
  const flagged = [...byCustomer].flatMap(([customerId, group]) => {
    if (group.length < 6) return [];
    const delays = group.slice(0, 6).map((invoice) => (Date.parse(invoice.paid_date) - Date.parse(invoice.due_date)) / dayMilliseconds);
    const recent = average(delays.slice(0, 3));
    const earlier = average(delays.slice(3));
    return recent >= 7 && recent - earlier >= 7 ? [{ customerId, recent, earlier, invoice: group[0] }] : [];
  }).slice(0, 8);
  const customers = flagged.length ? await rows(customerIdentities(db, companyId).in("id", flagged.map((flag) => flag.customerId))) : [];
  const names = new Map((customers ?? []).map((customer) => [customer.id, customer.company_name || customer.customer_name]));
  return flagged.map(({ customerId, recent, earlier, invoice }) => evidence("invoice", invoice.id, names.get(customerId) ?? invoice.invoice_number,
    `Latest three fully paid invoices averaged ${decimal(recent)} days past due versus ${decimal(earlier)} for the prior three. Latest source ${invoice.invoice_number}.`));
}

async function dieSignals(db: RecordClient): Promise<FactoryEvidence[]> {
  const dies = await rows(db.rpc("get_factory_die_corrections")) as {
    id: string; die_number: string; profile_id: string; total_runs: number; correction_count: number;
  }[] | null;
  const byProfile = new Map<string, { id: string; name: string; runs: number; corrections: number }[]>();
  for (const die of dies ?? []) {
    const group = byProfile.get(die.profile_id) ?? [];
    group.push({ id: die.id, name: die.die_number, runs: Number(die.total_runs), corrections: Number(die.correction_count) });
    byProfile.set(die.profile_id, group);
  }
  return [...byProfile.values()].flatMap((dies) => {
    if (dies.length < 3) return [];
    const runs = dies.reduce((total, die) => total + die.runs, 0);
    const corrections = dies.reduce((total, die) => total + die.corrections, 0);
    return dies.flatMap((die) => {
      const rate = die.corrections * 100 / die.runs;
      const peerRate = (corrections - die.corrections) * 100 / (runs - die.runs);
      return rate >= peerRate + 5 && rate >= 2 * peerRate ? [evidence("die", die.id, die.name,
        `${decimal(rate)} recorded corrections per 100 runs vs ${decimal(peerRate)} across ${dies.length - 1} dies for the same profile.`)] : [];
    });
  }).slice(0, 8);
}

export async function reviewFactorySignals(db: RecordClient, actor: SessionContext): Promise<FactorySignalGroup[]> {
  const { role, companyId } = actor;
  const checks: { group: FactorySignalGroup["group"]; title: string; read: () => Promise<FactoryEvidence[]>; description: string }[] = [];
  if (can(role, "read", "production")) checks.push({ group: "recovery", title: "Profile recovery", read: () => recoverySignals(db, companyId),
    description: "Latest measured job vs 3 to 12 earlier measured jobs per profile, within 250 recent jobs. Flags differences of 8 percentage points or more." });
  if (can(role, "read", "foundry")) checks.push({ group: "cast", title: "Cast weight balance", read: () => castSignals(db, companyId),
    description: "Flags recorded melt loss at 80% or more of the batch's planned loss allowance, from the latest 60 casts with a recorded charge and loss." });
  if (can(role, "read", "financials")) checks.push({ group: "payments", title: "Payment timing", read: () => paymentSignals(db, companyId),
    description: "Compares groups of three fully paid invoices per customer, from the latest 400 eligible invoices. Flags a delay of at least seven days and a seven-day deterioration." });
  if (["owner", "admin", "production_manager", "quality"].includes(role) && can(role, "read", "dies")) checks.push({ group: "die", title: "Die correction rate", read: () => dieSignals(db),
    description: "Compares corrections per 100 runs against at least two peers for the same profile, among the latest 250 dies with at least ten reported runs." });
  return Promise.all(checks.map(async ({ group, title, read, description }) => {
    try {
      return { group, title, description, evidence: await read() };
    } catch {
      return { group, title, description: "Source records could not be loaded. Retry before relying on this check.", evidence: [] };
    }
  }));
}

export async function draftFromFactoryRecord(db: RecordClient, actor: SessionContext, kind: "follow_up" | "ncr" | "handover", id: string) {
  if (kind === "follow_up" && can(actor.role, "read", "orders")) {
    const row = await rows(orderDispatchRecords(db, actor.companyId).eq("id", id).maybeSingle()
      .overrideTypes<{ id: string; order_number: string; current_stage: string; expected_dispatch_date: string | null }, { merge: false }>());
    if (!row) return null;
    const stage = row.current_stage.replaceAll("_", " ");
    return { title: "Order follow-up", evidence: [evidence("order", row.id, row.order_number, stage)],
      text: `Hello, here is the update on order ${row.order_number}. Its current recorded stage is ${stage}.${row.expected_dispatch_date ? ` The date currently on the order is ${row.expected_dispatch_date}.` : ""} We will confirm the next milestone once it has been verified.` };
  }
  if (kind === "ncr" && can(actor.role, "read", "quality")) {
    const row = await rows(db.from("quality_inspections").select("id, batch_number, inspection_date, status, quantity_checked_kg, dimensional_variance, surface_finish_ok")
      .eq("company_id", actor.companyId).eq("id", id).maybeSingle()
      .overrideTypes<{ id: string; batch_number: string | null; inspection_date: string; status: string; quantity_checked_kg: number | null;
        dimensional_variance: string | null; surface_finish_ok: boolean | null }, { merge: false }>());
    if (!row) return null;
    const label = row.batch_number || "Inspection";
    return { title: "NCR summary", evidence: [evidence("quality_inspection", row.id, label, row.status)],
      text: `Inspection ${label}, ${String(row.inspection_date).slice(0, 10)}. Status is ${row.status.replaceAll("_", " ")}. Measured sample ${row.quantity_checked_kg ?? "unrecorded"} kg. Dimensional observations: ${row.dimensional_variance || "unrecorded"}. Surface finish check: ${row.surface_finish_ok == null ? "unrecorded" : row.surface_finish_ok ? "passed" : "failed"}. Confirm the affected quantity, containment and disposition with Quality.` };
  }
  if (kind === "handover" && canReadHandover(actor.role)) {
    const result = await db.rpc("shift_handover_command", { p_command: "handover.load", p_payload: { handover_id: id } });
    if (result.error?.code === "42501" || result.error?.message === "Handover is unavailable") return null;
    if (result.error) throw result.error;
    const record = handoverRecordSchema.parse(result.data);
    const open = record.summary.jobs.filter((job) => job.category !== "completed").slice(0, 10);
    return { title: "Shift handover note", evidence: [{ label: record.shift_label, detail: record.status, href: `/production/handover/${record.id}` }],
      text: [`${record.shift_label} · ${record.summary.jobs_total} jobs · ${record.summary.exceptions_total} recorded exceptions · ${record.summary.pending_loads_total} pending loads.`,
        ...open.map((job) => `${job.job_number ?? "Job"} · ${job.category}${job.hold_reason ? ` · ${job.hold_reason}` : ""}`),
        record.note ? `Supervisor note: ${record.note}` : null].filter(Boolean).join("\n") };
  }
  return null;
}
