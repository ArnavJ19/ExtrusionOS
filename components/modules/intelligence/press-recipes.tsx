"use client";

import { useState, type FormEvent } from "react";
import Link from "next/link";
import { RECIPE_NUMBERS, type RecipeSettings } from "@/lib/intelligence/press-planning";
import type { Option } from "@/lib/intelligence/options";
import { profilePressRecommendationAction } from "@/lib/actions/press-recommendation";
import type { PressOption } from "@/lib/calculations/press-selection";
import { Empty, Failure, Loading, Message, Section, buttonClass, fsWrite, inputClass, secondaryClass, useFsRead, type Note } from "./shared";

type Run = {
  job_id: string; job_number: string; recovery_percent: number | null; kg_per_hour: number | null;
  actuals: RecipeSettings; ageing_recipe_id: string | null;
};
type Revision = {
  id: string; revision: number; standard_kg_per_hour: number; standard_recovery_percent: number; die_change_minutes: number;
  settings: RecipeSettings; ageing_recipe_id: string | null; status: string; note: string;
};
type Card = {
  standard: Revision | null; draft: Revision | null; started_recipe: Revision | null; captured_at_start: boolean;
  last_run: Run | null; best_recovery: Run | null; best_speed: Run | null; suggested: Run | null; job_actuals: Run | null;
  ageing_options: Option[]; history: Revision[]; assigned?: boolean; status?: string;
};

const rpc = "fs_press_planning";
const labels = [...RECIPE_NUMBERS.map(([key, title]) => [key, title] as const), ["quench_type", "Quench type"], ["cut_plan", "Cut length plan"]] as const;

function RecipeValues({ settings, ageing }: { settings: RecipeSettings; ageing?: string }) {
  return <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm sm:grid-cols-3 xl:grid-cols-4">
    {labels.map(([key, title]) => <div key={key} className="min-w-0">
      <dt className="text-xs text-neutral-600">{title}</dt><dd className="break-words font-semibold">{settings[key]}</dd>
    </div>)}
    <div className="min-w-0"><dt className="text-xs text-neutral-600">Ageing recipe</dt><dd className="break-words font-semibold">{ageing ?? "None recorded"}</dd></div>
  </dl>;
}

function ActualRun({ title, run }: { title: string; run: Run | null }) {
  return <div className="rounded-xl border border-neutral-200 p-3 text-sm">
    <p className="font-bold">{title}</p>
    {run ? <><Link className="text-sm underline" href={`/production/${run.job_id}`}>{run.job_number}</Link>
      <p className="text-xs text-neutral-600">{run.recovery_percent ?? "Unknown"}% recovery · {run.kg_per_hour ?? "Unknown"} kg/hour</p></>
      : <p className="text-xs text-neutral-600">No measured run yet</p>}
  </div>;
}

function readSettings(form: FormData): RecipeSettings {
  return {
    billet_temperature_c: Number(form.get("billet_temperature_c")),
    container_temperature_c: Number(form.get("container_temperature_c")),
    die_temperature_c: Number(form.get("die_temperature_c")),
    billet_length_mm: Number(form.get("billet_length_mm")),
    ram_speed_mm_s: Number(form.get("ram_speed_mm_s")),
    exit_temperature_c: Number(form.get("exit_temperature_c")),
    puller_force_kn: Number(form.get("puller_force_kn")),
    stretch_percent: Number(form.get("stretch_percent")),
    quench_type: String(form.get("quench_type")),
    cut_plan: String(form.get("cut_plan"))
  };
}

function RecipeForm({ options, seed, ageingId, standard, suggestion, onSave, actual }: {
  options: Option[]; seed?: Partial<RecipeSettings>; ageingId?: string | null; standard?: Pick<Revision, "standard_kg_per_hour" | "standard_recovery_percent" | "die_change_minutes" | "note"> | null; suggestion?: Run | null;
  onSave: (data: FormData) => Promise<void>; actual?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    try { await onSave(form); } finally { setBusy(false); }
  }
  return <form className="space-y-3 rounded-xl bg-neutral-50 p-3" onSubmit={submit}>
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-4">
      {RECIPE_NUMBERS.map(([key, title, min, max, step]) => <label key={key} className="min-w-0 text-xs font-bold">{title}
        <input required type="number" name={key} className={inputClass} min={min} max={max} step={step} defaultValue={seed?.[key]} />
      </label>)}
      <label className="min-w-0 text-xs font-bold">Quench type<input name="quench_type" className={inputClass} required minLength={2} maxLength={80} defaultValue={seed?.quench_type} /></label>
      <label className="min-w-0 text-xs font-bold">Cut length plan<input name="cut_plan" className={inputClass} required minLength={2} maxLength={300} defaultValue={seed?.cut_plan} /></label>
      <label className="min-w-0 text-xs font-bold">Ageing recipe<select name="ageing_recipe_id" className={inputClass} defaultValue={ageingId ?? ""}>
        <option value="">None</option>{options.map(o => <option key={o.id} value={o.id}>{o.label}</option>)}
      </select></label>
    </div>
    {!actual && <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
      <label className="text-xs font-bold">Standard kg/hour<input name="rate" type="number" className={inputClass} required min="0.01" max="100000" step="0.01" defaultValue={suggestion?.kg_per_hour ?? standard?.standard_kg_per_hour} /></label>
      <label className="text-xs font-bold">Standard recovery (%)<input name="recovery" type="number" className={inputClass} required min="0.01" max="100" step="0.01" defaultValue={suggestion?.recovery_percent ?? standard?.standard_recovery_percent} /></label>
      <label className="text-xs font-bold">Die change (minutes)<input name="change" type="number" className={inputClass} required min="0" max="480" step="1" defaultValue={standard?.die_change_minutes} /></label>
      <label className="text-xs font-bold">Source or revision note<input name="note" className={inputClass} required minLength={5} maxLength={300} defaultValue={standard?.note} /></label>
    </div>}
    <button className={buttonClass} disabled={busy} type="submit">{busy ? "Saving…" : actual ? "Record actual settings" : "Save recipe draft"}</button>
  </form>;
}

function PairCard({ profile, machine, canManage }: { profile: string; machine: string; canManage: boolean }) {
  const key = { profile_id: profile, machine_id: machine };
  const read = useFsRead<Card>(rpc, "recipe.get", key);
  const [message, setMessage] = useState<Note>(null);
  const [copy, setCopy] = useState(false);
  const [approving, setApproving] = useState(false);
  const [calculated, setCalculated] = useState<{ option: PressOption; settings: Partial<RecipeSettings> } | null>(null);
  const [calculating, setCalculating] = useState(false);
  async function calculate() {
    setCalculating(true); setMessage(null);
    try {
      const result = await profilePressRecommendationAction(profile);
      if (!result.success) { setMessage({ tone: "error", text: result.error }); return; }
      const { recommendation, quench } = result.data;
      if (!recommendation.ok) { setMessage({ tone: "error", text: recommendation.message }); return; }
      const option = recommendation.options.find(o => o.machine_id === machine);
      if (!option) { setMessage({ tone: "error", text: "Enter this press's capacity and billet diameter in Machines first." }); return; }
      if (!option.suitable) { setMessage({ tone: "error", text: `${option.machine_name} does not suit this profile: ${option.blockers[0]}` }); return; }
      if (option.cavities !== option.recorded_cavities) { setMessage({ tone: "error", text: `These settings need a die with ${option.cavities} cavities, but the die record shows ${option.recorded_cavities}. Correct the number of cavities on the die, or add the right die, then calculate again.` }); return; }
      setCopy(false);
      setCalculated({ option, settings: {
        billet_temperature_c: option.billet_temperature_c, container_temperature_c: option.container_temperature_c, die_temperature_c: option.die_temperature_c,
        billet_length_mm: option.billet_length_mm, ram_speed_mm_s: option.ram_speed_mm_s, exit_temperature_c: option.exit_temperature_c,
        quench_type: quench ?? undefined, cut_plan: `${option.cut_length_m} m lengths, ${option.pieces_per_push} per push`
      } });
    } catch { setMessage({ tone: "error", text: "Could not calculate the settings. Try again." }); }
    finally { setCalculating(false); }
  }
  if (read.error) return <Failure text={read.error} />;
  if (!read.data) return <Loading what="recipe card" />;
  const { standard, draft, suggested, last_run, best_speed, best_recovery, history, ageing_options: ageing } = read.data;
  const seedRun = copy ? suggested : null;
  const label = (id: string | null) => ageing.find(o => o.id === id)?.label;
  return <div className="space-y-4">
    <Section title="Approved press standard" description={standard ? `Revision ${standard.revision} · ${standard.standard_kg_per_hour} kg/hour · ${standard.standard_recovery_percent}% recovery · ${standard.die_change_minutes} min die change` : undefined}>
      {standard ? <RecipeValues settings={standard.settings} ageing={label(standard.ageing_recipe_id)} />
        : <Empty>No approved settings have been recorded for this profile and press.</Empty>}
    </Section>
    <div className="grid gap-2 sm:grid-cols-3">
      <ActualRun title="Last run recorded" run={last_run} /><ActualRun title="Best recovery" run={best_recovery} /><ActualRun title="Best speed" run={best_speed} />
    </div>
    {last_run && <Section title="Last measured settings"><RecipeValues settings={last_run.actuals} ageing={label(last_run.ageing_recipe_id)} /></Section>}
    <Message value={message} />
    {draft ? <Section title={`Revision ${draft.revision} awaiting approval`} description={draft.note}>
      <p className="text-sm font-semibold">{draft.standard_kg_per_hour} kg/hour · {draft.standard_recovery_percent}% recovery · {draft.die_change_minutes} min die change</p>
      <RecipeValues settings={draft.settings} ageing={label(draft.ageing_recipe_id)} />
      {canManage && <button type="button" className={buttonClass} disabled={approving} onClick={async () => {
        setApproving(true);
        try {
          const saved = await fsWrite(rpc, "recipe.approve", { id: draft.id }, setMessage, "Recipe revision approved.");
          if (saved) { setCopy(false); setCalculated(null); await read.reload(); }
        } finally { setApproving(false); }
      }}>Approve recipe</button>}
    </Section> : canManage && <Section title={standard ? "Draft a new revision" : "Draft the first standard"}>
      {suggested && <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm">
        <p className="font-bold">Revision suggested from {suggested.job_number}</p>
        <p>{suggested.recovery_percent}% recovery and {suggested.kg_per_hour} kg/hour. The proposal uses measured runs against the current standard.</p>
        <button type="button" className={secondaryClass} onClick={() => { setCalculated(null); setCopy(!copy); }}>{copy ? "Use the current standard" : "Copy measured settings"}</button>
      </div>}
      <div className="space-y-2">
        <button type="button" className={secondaryClass} disabled={calculating} onClick={calculated ? () => setCalculated(null) : calculate}>{calculating ? "Calculating…" : calculated ? "Clear calculated settings" : "Use calculated settings"}</button>
        {calculated && <p className="text-sm">Starting values for {calculated.option.machine_name}: about {calculated.option.force_ton} t ({calculated.option.load_percent}% of the press). Enter the puller force and stretch, then confirm the rest on a die trial.</p>}
      </div>
      <RecipeForm key={calculated ? "calculated" : seedRun?.job_id ?? standard?.id ?? "new"} options={ageing} seed={calculated?.settings ?? seedRun?.actuals ?? standard?.settings} ageingId={seedRun?.ageing_recipe_id ?? standard?.ageing_recipe_id}
        standard={calculated ? { standard_kg_per_hour: calculated.option.kg_per_hour, standard_recovery_percent: calculated.option.recovery_percent, die_change_minutes: calculated.option.die_change_minutes,
          note: "Calculated starting settings. Confirm on a die trial." } : standard && { ...standard, note: "" }} suggestion={seedRun} onSave={async form => {
          const saved = await fsWrite(rpc, "recipe.draft", {
            ...key, settings: readSettings(form), ageing_recipe_id: String(form.get("ageing_recipe_id")) || undefined,
            standard_kg_per_hour: Number(form.get("rate")), standard_recovery_percent: Number(form.get("recovery")),
            die_change_minutes: Number(form.get("change")), note: String(form.get("note")), source_job_id: seedRun?.job_id
          }, setMessage, "Recipe draft saved.");
          if (saved) await read.reload();
        }} />
    </Section>}
    {history.length > 1 && <Section title="Recipe revisions">
      <ul className="divide-y text-sm">{history.map(item => <li key={item.id} className="py-2">
        <details><summary className="cursor-pointer font-semibold">Revision {item.revision} · {item.status} · {item.standard_kg_per_hour} kg/hour</summary>
          <p className="my-2 text-xs">{item.note}</p><RecipeValues settings={item.settings} ageing={label(item.ageing_recipe_id)} />
        </details>
      </li>)}</ul>
    </Section>}
  </div>;
}

export function RecipeWorkspace({ presses, profiles, canManage }: { presses: Option[]; profiles: Option[]; canManage: boolean }) {
  const [profile, setProfile] = useState("");
  const [press, setPress] = useState("");
  const [filter, setFilter] = useState("");
  const matching = profiles.filter(p => p.id === profile || p.label.toLowerCase().includes(filter.trim().toLowerCase()));
  return <div className="space-y-4">
    <Section title="Profile and press">
      <div className="grid gap-3 sm:grid-cols-3">
        <label className="text-xs font-bold">Find profile<input className={inputClass} value={filter} onChange={e => setFilter(e.target.value)} /></label>
        <label className="text-xs font-bold">Profile<select aria-label="Profile" className={inputClass} value={profile} onChange={e => setProfile(e.target.value)}>
          <option value="">Choose a profile</option>{matching.map(o => <option key={o.id} value={o.id}>{o.label}</option>)}
        </select></label>
        <label className="text-xs font-bold">Press<select aria-label="Press" className={inputClass} value={press} onChange={e => setPress(e.target.value)}>
          <option value="">Choose a press</option>{presses.map(o => <option key={o.id} value={o.id}>{o.label}</option>)}
        </select></label>
      </div>
    </Section>
    {profile && press && <PairCard key={`${profile}:${press}`} profile={profile} machine={press} canManage={canManage} />}
  </div>;
}

export function JobRecipePanel({ jobId, canRecord }: { jobId: string; canRecord: boolean }) {
  const read = useFsRead<Card>(rpc, "recipe.job", { job_id: jobId });
  const [message, setMessage] = useState<Note>(null);
  const card = read.data;
  const standard = card?.captured_at_start ? card.started_recipe : card?.status === "completed" ? null : card?.standard;
  const ageing = (id: string | null) => card?.ageing_options.find(o => o.id === id)?.label;
  return <Section title="Process recipe">
    {read.error ? <Failure text={read.error} /> : !card ? <Loading what="job recipe" /> : card.assigned === false
      ? <Empty>Assign the job to a press to see its recipe.</Empty> : <>
        {standard ? <><p className="text-sm font-bold">Revision {standard.revision} · {card.captured_at_start ? "Captured at job start" : "Approved standard"}</p>
          <RecipeValues settings={standard.settings} ageing={ageing(standard.ageing_recipe_id)} /></>
          : <Empty>{card.captured_at_start || card.status === "completed" ? "No approved recipe was captured for this run." : "No approved recipe covers this profile and press."}</Empty>}
        {card.job_actuals && <div className="space-y-2 rounded-xl border p-3"><p className="font-bold">Recorded actual settings</p>
          <RecipeValues settings={card.job_actuals.actuals} ageing={ageing(card.job_actuals.ageing_recipe_id)} />
        </div>}
        <Message value={message} />
        {canRecord && card.status === "completed" && !card.job_actuals && <RecipeForm options={card.ageing_options} actual onSave={async form => {
          const saved = await fsWrite(rpc, "recipe.actuals", {
            job_id: jobId, settings: readSettings(form), ageing_recipe_id: String(form.get("ageing_recipe_id")) || undefined
          }, setMessage, "Actual settings recorded on this job.");
          if (saved) await read.reload();
        }} />}
      </>}
  </Section>;
}
