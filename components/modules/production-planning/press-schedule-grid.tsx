"use client";

import { ShowMore } from "@/components/ui/show-more";
import { barPercent } from "@/lib/calculations/share";
import { useEffect, useMemo, useState, useTransition, type DragEvent } from "react";
import { useRouter } from "next/navigation";
import { CalendarClock, LockKeyhole, Send } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { ReadinessBadge } from "@/components/modules/production-planning/readiness-badge";
import { assignProductionJobToPressAction, releaseProductionJobToPressAction, saveProductionScheduleSlotAction } from "@/lib/actions/production";
import { intelligenceAction } from "@/lib/actions/intelligence";
import { formatWeight } from "@/lib/utils/format";
import { formatBusinessDateTime } from "@/lib/utils/business-date";
import { roundHalfUp } from "@/lib/calculations/pcda/rounding";
import type { PressRecommendation } from "@/lib/calculations/press-selection";
import { PressRecommendationPanel } from "@/components/modules/production-planning/press-recommendation";

type Press = {
  id: string;
  machine_name: string;
  machine_type: string;
  status: string;
  press_capacity_ton: number | null;
};

type Job = {
  id: string;
  job_number: string;
  status: string;
  planned_date: string | null;
  planned_quantity_kg: number | null;
  shift: string | null;
  machine_id: string | null;
  order?: { order_number?: string | null; priority?: string | null; customers?: { company_name?: string | null; customer_name?: string | null } | null } | null;
  profile?: { profile_code?: string | null; profile_name?: string | null } | null;
  die?: { die_number?: string | null } | null;
};

type Slot = {
  id: string;
  production_job_id: string;
  machine_id: string;
  planned_start_at: string;
  planned_end_at: string | null;
  shift: string | null;
  sequence_number: number | null;
  capacity_kg: number | null;
  status: string;
};

function machineName(presses: Press[], id: string | null | undefined) {
  return presses.find((press) => press.id === id)?.machine_name ?? "Unassigned";
}

const pressTime = (value: string) => new Date(Date.parse(value) + 330 * 60000).toISOString().slice(0, 16);
const isoPressTime = (value: string) => new Date(`${value}+05:30`).toISOString();
const slotDuration = (slot: Slot) => slot.planned_end_at
  ? Math.max(0, roundHalfUp((Date.parse(slot.planned_end_at) - Date.parse(slot.planned_start_at)) / 60000)) : 0;
type Suggestion = { shift: string; starts_at: string; ends_at: string; minutes: number; kg: number; recipe_revision: number };

/** A job can take a new press slot when it has no active (scheduled or released) slot. A press chosen on the job form
 * (production_jobs.machine_id) is only a preference and does not make the job scheduled. */
export function jobsWithoutActiveSlot<T extends { id: string }>(jobs: T[], activeSlotJobIds: Iterable<string>) {
  const active = new Set(activeSlotJobIds);
  return jobs.filter((job) => !active.has(job.id));
}

export function PressScheduleGrid({ presses, jobs, slots, activeSlotJobIds, canUpdate, canSuggest = false, recommendations = {} }: {
  presses: Press[]; jobs: Job[]; slots: Slot[]; activeSlotJobIds: string[]; canUpdate: boolean; canSuggest?: boolean;
  recommendations?: Record<string, PressRecommendation>;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const activeJobIds = useMemo(
    () => [...activeSlotJobIds, ...slots.filter((slot) => ["scheduled", "released"].includes(slot.status)).map((slot) => slot.production_job_id)],
    [activeSlotJobIds, slots]
  );
  const unslottedJobs = useMemo(() => jobsWithoutActiveSlot(jobs, activeJobIds), [jobs, activeJobIds]);
  const schedulableJobs = useMemo(() => unslottedJobs.filter((job) => ["planned", "ready", "on_hold"].includes(job.status)), [unslottedJobs]);
  const recommendationFor = (jobId: string) => Object.hasOwn(recommendations, jobId) ? recommendations[jobId] : undefined;
  // The press already chosen on the job, otherwise the recommended one. The planner can change either.
  function startingPress(job: Job | undefined) {
    if (!job) return undefined;
    const advice = recommendationFor(job.id);
    return [job.machine_id, advice?.ok ? advice.recommended : null].find((id) => id && presses.some((press) => press.id === id)) ?? undefined;
  }
  const [endRepairs, setEndRepairs] = useState<Record<string, string>>({});
  const [selectedJobId, setSelectedJobId] = useState(schedulableJobs[0]?.id ?? "");
  const [selectedPressId, setSelectedPressId] = useState(() => startingPress(schedulableJobs[0]) ?? presses[0]?.id ?? "");
  const [plannedStart, setPlannedStart] = useState(() => pressTime(new Date().toISOString()));
  const [plannedEnd, setPlannedEnd] = useState("");
  const [shift, setShift] = useState("");
  const [sequence, setSequence] = useState("0");
  const [editing, setEditing] = useState<Slot | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ error: boolean; text: string } | null>(null);
  const [suggestedKg, setSuggestedKg] = useState<number>();

  const jobsById = useMemo(() => new Map(jobs.map((job) => [job.id, job])), [jobs]);
  const slotsByPress = useMemo(() => {
    const grouped = new Map<string, Slot[]>();
    for (const slot of slots) {
      const existing = grouped.get(slot.machine_id) ?? [];
      existing.push(slot);
      grouped.set(slot.machine_id, existing);
    }
    for (const group of grouped.values()) {
      group.sort((a, b) => new Date(a.planned_start_at).getTime() - new Date(b.planned_start_at).getTime() || Number(a.sequence_number ?? 0) - Number(b.sequence_number ?? 0));
    }
    return grouped;
  }, [slots]);

  useEffect(() => {
    if (!editing && !schedulableJobs.some((job) => job.id === selectedJobId)) {
      selectJob(schedulableJobs[0]?.id ?? "");
    }
  }, [editing, schedulableJobs, selectedJobId]);

  useEffect(() => {
    if (editing) document.getElementById("assign-press-slot")?.scrollIntoView({ block: "start" });
  }, [editing]);

  function selectJob(jobId: string) {
    setSelectedJobId(jobId);
    setSuggestedKg(undefined);
    const start = startingPress(jobsById.get(jobId));
    if (start) setSelectedPressId(start);
  }

  function beginMove(slot: Slot, machineId = slot.machine_id) {
    if (!canUpdate || isPending || slot.status !== "scheduled" || !slot.planned_end_at) return;
    setEditing(slot);
    setSelectedJobId(slot.production_job_id);
    setSelectedPressId(machineId);
    setPlannedStart(pressTime(slot.planned_start_at));
    setPlannedEnd(pressTime(slot.planned_end_at));
    setShift(slot.shift ?? "");
    setSequence(String(slot.sequence_number ?? 0));
    setSuggestedKg(undefined);
    setNotice(null);
  }

  function dropOnPress(event: DragEvent, machineId: string) {
    event.preventDefault();
    const slot = slots.find(s => s.id === dragging);
    setDragging(null);
    if (slot) beginMove(slot, machineId);
  }

  function clearMove() {
    setEditing(null);
    selectJob(schedulableJobs[0]?.id ?? "");
    setPlannedEnd("");
    setNotice(null);
  }

  function suggestSlot() {
    if (!canSuggest || !selectedJobId || !selectedPressId) return;
    setNotice(null);
    startTransition(async () => {
      const result = await intelligenceAction("fs_press_planning", "schedule.suggest", {
        job_id: selectedJobId, machine_id: selectedPressId, day: plannedStart.slice(0, 10) || undefined
      });
      if (!result.success) { setNotice({ error: true, text: result.error }); return; }
      const slot = result.data as Suggestion;
      setPlannedStart(pressTime(slot.starts_at));
      setPlannedEnd(pressTime(slot.ends_at));
      setShift(slot.shift);
      setSuggestedKg(slot.kg);
      setNotice({ error: false, text: `${slot.minutes} minutes · ${formatWeight(slot.kg)} · recipe revision ${slot.recipe_revision}. Review the slot before saving.` });
    });
  }

  // Older slots could be saved without an end time; they must get one before release.
  async function setSlotEnd(slot: Slot) {
    if (!canUpdate) return toast.error("You do not have permission to schedule production.");
    const end = endRepairs[slot.id];
    if (!end) return toast.error("Choose the planned end time for this press slot.");
    startTransition(async () => {
      const result = await saveProductionScheduleSlotAction({
        id: slot.id,
        production_job_id: slot.production_job_id,
        machine_id: slot.machine_id,
        planned_start_at: slot.planned_start_at,
        planned_end_at: isoPressTime(end),
        shift: slot.shift,
        sequence_number: Number(slot.sequence_number ?? 0),
        capacity_kg: slot.capacity_kg,
        status: "scheduled"
      });
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      toast.success("Press slot end time saved");
      setEndRepairs((current) => { const next = { ...current }; delete next[slot.id]; return next; });
      router.refresh();
    });
  }

  async function scheduleJob() {
    if (!canUpdate) return toast.error("You do not have permission to schedule production.");
    if (!selectedJobId || !selectedPressId) return toast.error("Select a job and extrusion press.");
    if (!plannedStart || !plannedEnd) return toast.error("Select both a start and end time for the press slot.");
    startTransition(async () => {
      const requested = {
        production_job_id: selectedJobId,
        machine_id: selectedPressId,
        planned_start_at: isoPressTime(plannedStart),
        planned_end_at: isoPressTime(plannedEnd),
        shift: shift || null,
        sequence_number: Number(sequence || 0),
        capacity_kg: suggestedKg
      };
      const result = editing
        ? await saveProductionScheduleSlotAction({ ...requested, id: editing.id, capacity_kg: editing.capacity_kg, status: "scheduled" })
        : await assignProductionJobToPressAction(requested);
      if (!result.success) {
        setNotice({ error: true, text: result.error });
        toast.error(result.error);
        return;
      }
      const text = editing ? "Press slot moved." : "Production job scheduled on press.";
      if (editing) clearMove();
      setNotice({ error: false, text });
      toast.success(text);
      router.refresh();
    });
  }

  async function releaseJob(slotId: string) {
    if (!canUpdate) return toast.error("You do not have permission to release production.");
    startTransition(async () => {
      const result = await releaseProductionJobToPressAction(slotId);
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      toast.success("Production job released to press");
      router.refresh();
    });
  }

  const advice = recommendationFor(selectedJobId);

  return (
    <div className="space-y-5">
      <section id="assign-press-slot" className="scroll-mt-20 rounded-3xl border border-slate-200 bg-white p-5 shadow-sm" hidden={!editing && !schedulableJobs.length}>
        <div className="flex items-start gap-3">
          <CalendarClock className="mt-1 h-5 w-5 text-orange" />
          <div>
            <h2 className="section-title">{editing ? "Move Press Slot" : "Assign Press Slot"}</h2>
            <p className="mt-1 text-sm font-medium text-slate-600">Drag a scheduled job to another press or use Move slot. Review the shift and times before saving. Times are IST.</p>
          </div>
        </div>

        <div className="mt-5 grid gap-4 lg:grid-cols-6">
          <label className="block space-y-1.5 lg:col-span-3">
            <span className="form-label">Production job</span>
            <select className="form-input" value={selectedJobId} onChange={(event) => selectJob(event.target.value)} disabled={!canUpdate || isPending || !!editing}>
              {editing ? <option value={editing.production_job_id}>{jobsById.get(editing.production_job_id)?.job_number ?? "Scheduled job"}</option>
                : schedulableJobs.map((job) => <option key={job.id} value={job.id}>{job.job_number} · {job.order?.order_number ?? "Order"} · {job.profile?.profile_code ?? "Profile"}</option>)}
            </select>
          </label>
          <label className="block space-y-1.5 lg:col-span-3">
            <span className="form-label">Extrusion press</span>
            <select className="form-input" value={selectedPressId} onChange={(event) => { setSelectedPressId(event.target.value); setNotice(null); }} disabled={!canUpdate || isPending}>
              {presses.map((press) => <option key={press.id} value={press.id}>{press.machine_name} · {press.status}{advice?.ok && advice.recommended === press.id ? " · recommended" : ""}</option>)}
            </select>
          </label>
          <label className="block space-y-1.5 lg:col-span-2">
            <span className="form-label">Start</span>
            <input className="form-input" type="datetime-local" value={plannedStart} onChange={(event) => setPlannedStart(event.target.value)} disabled={!canUpdate || isPending} />
          </label>
          <label className="block space-y-1.5 lg:col-span-2">
            <span className="form-label">End</span>
            <input className="form-input" type="datetime-local" value={plannedEnd} onChange={(event) => setPlannedEnd(event.target.value)} required disabled={!canUpdate || isPending} />
          </label>
          <label className="block space-y-1.5">
            <span className="form-label">Shift</span>
            <input className="form-input" value={shift} onChange={(event) => setShift(event.target.value)} placeholder="Day / Night" disabled={!canUpdate || isPending} />
          </label>
          <label className="block space-y-1.5">
            <span className="form-label">Sequence</span>
            <input className="form-input" type="number" min="0" value={sequence} onChange={(event) => setSequence(event.target.value)} disabled={!canUpdate || isPending} />
          </label>
          <div className="flex flex-wrap items-end gap-2 lg:col-span-6">
            {canSuggest && <Button type="button" variant="secondary" onClick={suggestSlot} disabled={isPending || !selectedJobId || !selectedPressId}>Find feasible slot</Button>}
            <Button type="button" onClick={scheduleJob} disabled={!canUpdate || isPending || (!editing && !schedulableJobs.length) || !presses.length}>
              {editing ? "Save slot move" : "Schedule Job"}
            </Button>
            {editing && <Button type="button" variant="secondary" onClick={clearMove} disabled={isPending}>Cancel move</Button>}
          </div>
        </div>
        {advice && <div className="mt-5 border-t border-slate-200 pt-5">
          <PressRecommendationPanel result={advice} chosen={selectedPressId} onChoose={canUpdate && !isPending ? (id) => { setSelectedPressId(id); setNotice(null); } : undefined} />
        </div>}
      </section>
      {notice && <p role={notice.error ? "alert" : "status"} className={`rounded-xl border bg-white p-3 text-sm font-bold ${notice.error ? "text-rose-700" : "text-emerald-800"}`}>{notice.text}</p>}

      <section className={`grid gap-4 ${presses.length > 1 ? "md:grid-cols-2" : ""} ${presses.length > 2 ? "xl:grid-cols-3" : ""}`}>
        <ShowMore as="div" noun="presses" initial={6}>{[...presses].sort((a, b) => Number(Boolean(slotsByPress.get(b.id)?.length)) - Number(Boolean(slotsByPress.get(a.id)?.length))).map((press) => {
          const pressSlots = slotsByPress.get(press.id) ?? [];
          return (
            <div key={press.id} aria-label={press.machine_name}
              className={`rounded-3xl border bg-white p-5 shadow-sm ${dragging ? "border-orange-500" : "border-slate-200"}`}
              onDragOver={event => { if (dragging && canUpdate) event.preventDefault(); }} onDrop={event => dropOnPress(event, press.id)}>
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h3 className="font-black text-slate-950">{press.machine_name}</h3>
                  <p className="mt-1 text-xs font-semibold text-slate-500">{press.press_capacity_ton ? `${press.press_capacity_ton} ton press` : "Capacity not captured"}</p>
                </div>
                <ReadinessBadge status={press.status} />
              </div>
              <div className="mt-4 space-y-3">
                {pressSlots.length ? <ShowMore as="div" noun="slots" initial={5}>{pressSlots.map((slot) => {
                  const job = jobsById.get(slot.production_job_id);
                  const duration = slotDuration(slot);
                  const movable = canUpdate && !isPending && slot.status === "scheduled" && Boolean(slot.planned_end_at);
                  return (
                    <div key={slot.id} draggable={movable}
                      onDragStart={event => { if (movable) { event.dataTransfer.setData("text/plain", slot.id); event.dataTransfer.effectAllowed = "move"; setDragging(slot.id); } }}
                      onDragEnd={() => setDragging(null)}
                      className={`rounded-2xl border border-slate-200 bg-slate-50 p-4 ${movable ? "cursor-grab active:cursor-grabbing" : ""}`}>
                      <div className="flex items-start justify-between gap-3">
                        <div>
                          <p className="font-black text-slate-950">{job?.job_number ?? "Production job"}</p>
                          <p className="mt-1 text-xs font-semibold text-slate-500">{job?.order?.order_number ?? "Order"} · {job?.profile?.profile_code ?? "Profile"} · Die {job?.die?.die_number ?? "N/A"}</p>
                        </div>
                        <div className="shrink-0 whitespace-nowrap"><ReadinessBadge status={slot.status} /></div>
                      </div>
                      <div className="mt-3 grid gap-1 text-xs font-semibold text-slate-600">
                        <span>Start: <b className="text-slate-950">{formatBusinessDateTime(slot.planned_start_at)}</b></span>
                        <span>End: <b className="text-slate-950">{formatBusinessDateTime(slot.planned_end_at)}</b></span>
                        <span>Shift: <b className="text-slate-950">{slot.shift || job?.shift || "Not set"}</b></span>
                        <span>Capacity: <b className="text-slate-950">{formatWeight(slot.capacity_kg ?? job?.planned_quantity_kg ?? 0)}</b></span>
                      </div>
                      {duration > 0 && <div className="mt-2 space-y-1">
                        <span className="text-xs font-bold text-slate-700">{duration} min reserved</span>
                        <div aria-hidden="true" className="h-1.5 rounded-full bg-slate-200"><div className="h-full min-w-1 rounded-full bg-orange" style={{ width: `${barPercent(duration, 480)}%` }} /></div>
                      </div>}
                      <div className="mt-3 flex flex-wrap gap-2">
                        {movable && <Button type="button" variant="secondary" onClick={() => beginMove(slot)}>Move slot</Button>}
                        {slot.status === "released" ? (
                          <span className="inline-flex items-center gap-2 text-xs font-black text-emerald-700"><LockKeyhole className="h-3.5 w-3.5" /> Released</span>
                        ) : slot.status === "scheduled" && !slot.planned_end_at ? (
                          <div className="space-y-2">
                            <p className="text-xs font-bold text-amber-700">This slot has no planned end time. Set one before releasing it.</p>
                            <label className="block space-y-1">
                              <span className="form-label">Planned end</span>
                              <input
                                className="form-input"
                                type="datetime-local"
                                value={endRepairs[slot.id] ?? ""}
                                onChange={(event) => setEndRepairs((current) => ({ ...current, [slot.id]: event.target.value }))}
                                disabled={!canUpdate || isPending}
                              />
                            </label>
                            <Button type="button" variant="secondary" onClick={() => setSlotEnd(slot)} disabled={!canUpdate || isPending || !endRepairs[slot.id]}>
                              <CalendarClock className="h-4 w-4" /> Set end time
                            </Button>
                          </div>
                        ) : (
                          <Button type="button" variant="secondary" onClick={() => releaseJob(slot.id)} disabled={!canUpdate || isPending}>
                            <Send className="h-4 w-4" /> Release
                          </Button>
                        )}
                      </div>
                    </div>
                  );
                })}</ShowMore> : (
                  <div className="rounded-2xl border border-dashed border-slate-200 p-4 text-sm font-semibold text-slate-500">No scheduled slots in the selected planning window.</div>
                )}
              </div>
            </div>
          );
        })}</ShowMore>
      </section>

      <section className="rounded-3xl border border-slate-200 bg-white p-5 shadow-sm">
        <h2 className="section-title">Unscheduled / Ready Jobs</h2>
        {unslottedJobs.length ? <div className="mt-4 grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {unslottedJobs.map((job) => (
            <div key={job.id} className="rounded-2xl border border-slate-200 bg-slate-50 p-4">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <p className="font-black text-slate-950">{job.job_number}</p>
                  <p className="mt-1 text-xs font-semibold text-slate-500">{job.order?.order_number || "Order"} · {job.profile?.profile_code || "Profile"} · {machineName(presses, job.machine_id)}</p>
                </div>
                <ReadinessBadge status={job.status} />
              </div>
              <p className="mt-3 text-xs font-semibold text-slate-600">Planned kg: <b className="text-slate-950">{formatWeight(job.planned_quantity_kg ?? 0)}</b></p>
            </div>
          ))}
        </div> : <p className="mt-2 text-sm text-slate-600">Every ready job in this view has a press slot.</p>}
      </section>
    </div>
  );
}
