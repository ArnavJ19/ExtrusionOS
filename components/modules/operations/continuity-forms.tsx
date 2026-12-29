"use client";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { continuityAction } from "@/lib/actions/continuity";
import { BACKUP_KIND_LABEL, BACKUP_KINDS, BACKUP_MEDIUM_LABEL, BACKUP_MEDIUMS, DRILL_KIND_LABEL, DRILL_KINDS, DRILL_OUTCOMES, RESTORE_KINDS } from "@/lib/continuity/continuity";

const field = "min-h-11 field-full rounded-xl border px-3";
const text = (form: FormData, name: string) => String(form.get(name) ?? "").trim();
/** A datetime-local value is the device's local time; send it as an absolute instant. */
const instant = (value: string) => value ? new Date(value).toISOString() : "";

function useSubmit(after: string) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const run = (input: Parameters<typeof continuityAction>[0]) => start(async () => {
    const result = await continuityAction(input);
    if (!result.success) { setError(result.error); return; }
    setError(null); router.replace(after); router.refresh();
  });
  return { pending, error, setError, run };
}

// Phase 17 (§52): the receipt printed by scripts/dr/backup-database.mjs or backup-storage.mjs, or a provider backup.
export function RecordBackupForm({ medium = "other" }: { medium?: (typeof BACKUP_MEDIUMS)[number] }) {
  const { pending, error, run } = useSubmit("/settings/continuity/backups");
  const [offProvider, setOffProvider] = useState(true);
  return <form className="grid gap-3 rounded-2xl border border-slate-200 bg-white p-4 md:grid-cols-2" onSubmit={(event) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const size = Number.parseInt(text(form, "size_bytes"), 10), objects = text(form, "object_count");
    run({ command: "backup.record", payload: {
      kind: text(form, "kind") as (typeof BACKUP_KINDS)[number], taken_at: instant(text(form, "taken_at")), location_label: text(form, "location_label"),
      off_provider: offProvider, encryption: offProvider ? "aes-256-gcm" : "provider_managed",
      medium: offProvider ? text(form, "medium") as (typeof BACKUP_MEDIUMS)[number] : "other",
      ...(text(form, "sha256") ? { sha256: text(form, "sha256").toLowerCase() } : {}), ...(size > 0 ? { size_bytes: size } : {}),
      ...(objects ? { object_count: Number(objects) } : {}), ...(text(form, "tool") ? { tool: text(form, "tool") } : {}), ...(text(form, "note") ? { note: text(form, "note") } : {}),
    } });
  }}>
    <h2 className="font-bold md:col-span-2">Record a backup</h2>
    <label className="text-sm font-semibold">What was backed up<select name="kind" className={field}>{BACKUP_KINDS.map((k) => <option key={k} value={k}>{BACKUP_KIND_LABEL[k]}</option>)}</select></label>
    <label className="text-sm font-semibold">Taken at<input name="taken_at" type="datetime-local" required className={field} /></label>
    <fieldset className="text-sm md:col-span-2"><legend className="font-semibold">Where it is kept</legend>
      <label className="mr-4 inline-flex min-h-11 items-center gap-2"><input type="radio" checked={offProvider} onChange={() => setOffProvider(true)} />Outside Supabase and Vercel (encrypted by the backup script)</label>
      <label className="inline-flex min-h-11 items-center gap-2"><input type="radio" checked={!offProvider} onChange={() => setOffProvider(false)} />Supabase&apos;s own backup</label></fieldset>
    <label className="text-sm font-semibold md:col-span-2">Place (no passwords or signed links)<input name="location_label" required minLength={3} maxLength={200} className={field} placeholder="Office NAS \\backup\extrusionos, owner's encrypted drive" /></label>
    {offProvider ? <label className="text-sm font-semibold md:col-span-2">Kept on<select name="medium" defaultValue={medium} className={field}>{BACKUP_MEDIUMS.map((m) => <option key={m} value={m}>{BACKUP_MEDIUM_LABEL[m]}</option>)}</select></label> : null}
    {offProvider ? <label className="text-sm font-semibold md:col-span-2">SHA-256 from the receipt<input name="sha256" required pattern="[0-9a-fA-F]{64}" className={`${field} font-mono text-xs`} /></label> : null}
    <label className="text-sm font-semibold">Size in bytes (optional)<input name="size_bytes" type="number" min={1} className={field} /></label>
    <label className="text-sm font-semibold">Files in the copy (optional)<input name="object_count" type="number" min={0} className={field} /></label>
    <label className="text-sm font-semibold">Tool (optional)<input name="tool" maxLength={80} className={field} placeholder="backup-database.mjs" /></label>
    <label className="text-sm font-semibold">Note (optional)<input name="note" maxLength={1000} className={field} /></label>
    {error ? <p role="alert" className="text-sm font-semibold text-rose-700 md:col-span-2">{error}</p> : null}
    <button disabled={pending} className="min-h-11 rounded-xl bg-slate-900 px-4 font-semibold text-white disabled:opacity-60 md:col-span-2 md:justify-self-start">{pending ? "Saving…" : "Record backup"}</button>
  </form>;
}

export type BackupChoice = { id: string; kind: (typeof BACKUP_KINDS)[number]; label: string };

// Phase 17 (§52): a drill records when the failure was simulated, when recovery started and finished, the newest
// record present after a restore (for the data lost) and each check run.
export function RecordDrillForm({ backups }: { backups: BackupChoice[] }) {
  const { pending, error, setError, run } = useSubmit("/settings/continuity/drills");
  const [kind, setKind] = useState<(typeof DRILL_KINDS)[number]>("database_restore");
  const [checks, setChecks] = useState([{ name: "", passed: true }]);
  const restore = (RESTORE_KINDS as readonly string[]).includes(kind);
  const choices = backups.filter((b) => b.kind === (kind === "database_restore" ? "database" : "files"));
  return <form className="grid gap-3 rounded-2xl border border-slate-200 bg-white p-4 md:grid-cols-2" onSubmit={(event) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const named = checks.filter((c) => c.name.trim());
    if (!named.length) { setError("Record at least one check."); return; }
    run({ command: "drill.record", payload: {
      kind, failure_at: instant(text(form, "failure_at")), started_at: instant(text(form, "started_at")), finished_at: instant(text(form, "finished_at")),
      outcome: text(form, "outcome") as (typeof DRILL_OUTCOMES)[number], checks: named.map((c) => ({ name: c.name.trim(), passed: c.passed })),
      ...(restore ? { backup_id: text(form, "backup_id"), recovered_data_at: instant(text(form, "recovered_data_at")) } : {}),
      ...(text(form, "notes") ? { notes: text(form, "notes") } : {}),
    } });
  }}>
    <h2 className="font-bold md:col-span-2">Record a recovery drill</h2>
    <label className="text-sm font-semibold">Drill<select value={kind} onChange={(e) => setKind(e.target.value as (typeof DRILL_KINDS)[number])} className={field}>
      {DRILL_KINDS.map((k) => <option key={k} value={k}>{DRILL_KIND_LABEL[k]}</option>)}</select></label>
    {restore ? <label className="text-sm font-semibold">Backup restored<select name="backup_id" required className={field}>
      <option value="">Choose</option>{choices.map((b) => <option key={b.id} value={b.id}>{b.label}</option>)}</select></label> : <span />}
    <label className="text-sm font-semibold">Failure simulated at<input name="failure_at" type="datetime-local" required className={field} /></label>
    {restore ? <label className="text-sm font-semibold">Newest record present after restore<input name="recovered_data_at" type="datetime-local" required className={field} /></label> : <span />}
    <label className="text-sm font-semibold">Recovery started<input name="started_at" type="datetime-local" required className={field} /></label>
    <label className="text-sm font-semibold">Service restored<input name="finished_at" type="datetime-local" required className={field} /></label>
    <fieldset className="space-y-2 text-sm md:col-span-2"><legend className="font-semibold">Checks run after recovery</legend>
      {checks.map((c, n) => <div key={n} className="flex flex-wrap items-center gap-2">
        <input aria-label={`Check ${n + 1}`} value={c.name} maxLength={120} onChange={(e) => setChecks(checks.map((x, i) => i === n ? { ...x, name: e.target.value } : x))}
          className={`${field} flex-1`} placeholder="Stock ledger balances match the pre-failure report" />
        <label className="inline-flex min-h-11 items-center gap-2"><input type="checkbox" checked={c.passed} onChange={(e) => setChecks(checks.map((x, i) => i === n ? { ...x, passed: e.target.checked } : x))} />Passed</label>
      </div>)}
      {checks.length < 30 ? <button type="button" className="min-h-11 rounded-xl border px-3 font-semibold" onClick={() => setChecks([...checks, { name: "", passed: true }])}>Add a check</button> : null}
    </fieldset>
    <label className="text-sm font-semibold">Outcome<select name="outcome" className={field}>{DRILL_OUTCOMES.map((o) => <option key={o} value={o}>{o === "passed" ? "Passed" : o === "partial" ? "Partly recovered" : "Failed"}</option>)}</select></label>
    <label className="text-sm font-semibold">Notes (optional)<input name="notes" maxLength={2000} className={field} /></label>
    {error ? <p role="alert" className="text-sm font-semibold text-rose-700 md:col-span-2">{error}</p> : null}
    <button disabled={pending} className="min-h-11 rounded-xl bg-slate-900 px-4 font-semibold text-white disabled:opacity-60 md:col-span-2 md:justify-self-start">{pending ? "Saving…" : "Record drill"}</button>
  </form>;
}

export function ReviewDrillForm({ id }: { id: string }) {
  const { pending, error, run } = useSubmit("/settings/continuity/drills");
  return <form className="mt-3 space-y-2" onSubmit={(event) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const decision = (event.nativeEvent as SubmitEvent).submitter?.getAttribute("value") === "disputed" ? "disputed" : "confirmed";
    run({ command: "drill.review", payload: { id, decision, note: text(form, "note") } });
  }}>
    <label className="block text-sm font-semibold">What you checked (second person)
      <textarea name="note" required minLength={10} maxLength={1000} rows={2} className="w-full rounded-xl border p-3" /></label>
    {error ? <p role="alert" className="text-sm font-semibold text-rose-700">{error}</p> : null}
    <div className="flex flex-wrap gap-2">
      <button name="decision" value="confirmed" disabled={pending} className="min-h-11 rounded-xl bg-slate-900 px-4 font-semibold text-white disabled:opacity-60">Confirm</button>
      <button name="decision" value="disputed" disabled={pending} className="min-h-11 rounded-xl border bg-white px-4 font-semibold disabled:opacity-60">Dispute</button></div>
  </form>;
}
