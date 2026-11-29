"use client";

import { useEffect, useId, useState, type FormEvent } from "react";
import Link from "next/link";
import { parseScanInput } from "@/lib/qr/payload";
import { Empty, Failure, Loading, Message, Pager, Section, buttonClass, fsWrite, inputClass, secondaryClass, useFsRead, type Note } from "./shared";

const rpc = "fs_die_oven";
const dateTime = new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" });
const timestamp = (value: string) => dateTime.format(new Date(value));
type OvenRow = {
  job_id: string; job_number: string; die_id: string; die_number: string; machine_name: string | null;
  planned_start_at: string | null; preparation_id: string | null; status: string | null; in_oven: boolean;
  standard_name: string | null; preheat_started_at: string | null; oven_reference: string | null;
  load_by: string | null; min_soak_minutes: number | null; max_oven_minutes: number | null;
};
type Standard = { id: string; name: string; min_soak_minutes: number; max_oven_minutes: number | null };
type Dwell = {
  id: string; job_id: string; job_number: string; oven: string | null; unloaded_at: string;
  dwell_minutes: number | null; max_oven_minutes: number | null; over_limit: boolean | null; temperature_c: number | null;
  passed: boolean; actor_name: string;
};

function DieScan({ value, setValue }: { value: string; setValue: (s: string) => void }) {
  const [camera, setCamera] = useState(false);
  const [error, setError] = useState("");
  const scannerId = useId();
  useEffect(() => {
    if (!camera) return;
    if (typeof navigator.mediaDevices?.getUserMedia !== "function") return;
    let active = true;
    let scanner: import("html5-qrcode").Html5QrcodeScanner | undefined;
    void import("html5-qrcode").then(({ Html5QrcodeScanner }) => {
      if (!active) return;
      scanner = new Html5QrcodeScanner(scannerId, { fps: 8, qrbox: { width: 200, height: 200 } }, false);
      scanner.render(code => { setValue(code); setCamera(false); }, () => {});
    }).catch(() => { if (active) setError("Camera could not start. Enter the die code manually."); });
    return () => { active = false; void scanner?.clear().catch(() => {}); };
  }, [camera, scannerId, setValue]);
  return <div className="min-w-0">
    <label className="text-xs font-bold">Scanned die code<input className={inputClass} value={value} onChange={e => setValue(e.target.value)} required maxLength={200} autoComplete="off" /></label>
    <button type="button" className="mt-1 text-xs font-bold underline" onClick={() => {
      if (typeof navigator.mediaDevices?.getUserMedia !== "function") { setError("Camera access needs a secure browser connection. Enter the die code manually."); return; }
      setError(""); setCamera(!camera);
    }}>{camera ? "Close camera" : "Scan with camera"}</button>
    {camera && <div id={scannerId} className="max-w-sm overflow-hidden" />}
    {error && <p role="alert" className="text-xs text-rose-700">{error}</p>}
  </div>;
}

function ScanForm({ row, onDone, setMessage }: { row: OvenRow; onDone: () => Promise<void>; setMessage: (m: Note) => void }) {
  const [scan, setScan] = useState("");
  const [busy, setBusy] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const input = parseScanInput(scan);
    if (input.kind === "rejected" || (input.kind === "v1" && input.payload.entityType !== "die") || (input.kind === "v2" && input.entityType !== "die")) {
      setMessage({ tone: "error", text: "Scan an ExtrusionOS die label or enter its die code." });
      return;
    }
    const die = input.kind === "v1" ? input.payload.entityId : input.kind === "value" ? input.raw : input.entityId;
    const form = new FormData(event.currentTarget);
    setBusy(true);
    try {
      const result = await fsWrite<{ dwell_minutes?: number; over_limit?: boolean; passed?: boolean }>(rpc, row.in_oven ? "unload" : "load", {
        preparation_id: row.preparation_id, die_scan: die,
        ...(row.in_oven ? { temperature_c: Number(form.get("temperature")) } : { oven: form.get("oven") })
      }, setMessage);
      if (result) {
        const detail = row.in_oven ? `Die unloaded after ${result.dwell_minutes} min.` : "Die loaded. Dwell timing started.";
        const followup = result.passed === false ? " Preheat failed. Heat the die again before issue." : "";
        const over = result.over_limit ? " Maximum oven dwell exceeded." : "";
        setMessage({ tone: result.passed === false || result.over_limit ? "error" : "ok", text: detail + over + followup });
        await onDone();
      }
    } finally { setBusy(false); }
  }
  return <form className="grid gap-3 rounded-xl bg-neutral-50 p-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]" onSubmit={submit}>
    <DieScan value={scan} setValue={setScan} />
    {row.in_oven ? <label className="min-w-0 text-xs font-bold">Measured die temperature (°C)<input name="temperature" className={inputClass} required type="number" min={1} max={800} step={0.1} /></label>
      : <label className="min-w-0 text-xs font-bold">Oven code<input name="oven" className={inputClass} required maxLength={60} /></label>}
    <button className={`${buttonClass} justify-self-start sm:mt-4`} type="submit" disabled={busy}>{busy ? "Recording…" : row.in_oven ? "Scan out of oven" : "Scan into oven"}</button>
  </form>;
}

function DwellLimits({ onDone }: { onDone: () => Promise<void> }) {
  const read = useFsRead<Standard[]>(rpc, "standards", {});
  const [standard, setStandard] = useState("");
  const [message, setMessage] = useState<Note>(null);
  const [busy, setBusy] = useState(false);
  const selected = read.data?.find(x => x.id === standard);
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    try {
      const saved = await fsWrite(rpc, "limit", { standard_id: standard, max_oven_minutes: Number(form.get("minutes")), reason: form.get("reason") },
        setMessage, "Approved oven dwell limit recorded.");
      if (saved) await Promise.all([read.reload(), onDone()]);
    } finally { setBusy(false); }
  }
  return <details className="rounded-2xl border bg-white p-4">
    <summary className="cursor-pointer font-bold">Set an approved oven dwell limit</summary>
    <div className="mt-3 space-y-2">
      <Message value={message} />
      {read.error ? <Failure text={read.error} /> : !read.data ? <Loading what="approved standards" /> : read.data.length ? <>
        <form className="flex flex-wrap items-end gap-2" onSubmit={save}>
          <label className="min-w-0 flex-1 text-xs font-bold">Preheat standard<select className={inputClass} value={standard} onChange={e => setStandard(e.target.value)} required>
            <option value="">Choose a standard</option>{read.data.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select></label>
          {selected && <>
            <label className="min-w-0 text-xs font-bold">Maximum oven dwell (minutes)<input key={selected.id} name="minutes" className={inputClass} type="number" min={selected.min_soak_minutes} max={1440} defaultValue={selected.max_oven_minutes ?? undefined} required /></label>
            <label className="min-w-0 flex-1 text-xs font-bold">Approval or SOP reference<input name="reason" className={inputClass} required minLength={5} maxLength={300} /></label>
            <button type="submit" className={buttonClass} disabled={busy}>Save dwell limit</button>
          </>}
        </form>
        {selected && <p className="text-xs text-neutral-600">Approved minimum soak {selected.min_soak_minutes} min.</p>}
      </> : <Empty>Approve a preheat standard in Orchestration settings first.</Empty>}
      <Link href="/settings/orchestration" className="text-xs font-bold underline">Open preheat standard settings</Link>
    </div>
  </details>;
}

export function OvenWorkspace({ canScan, canManage }: { canScan: boolean; canManage: boolean }) {
  const [page, setPage] = useState(1);
  const [now, setNow] = useState(0);
  const [message, setMessage] = useState<Note>(null);
  const read = useFsRead<{ rows: OvenRow[]; total: number }>(rpc, "queue", { page });
  useEffect(() => {
    const tick = () => setNow(Date.now());
    const first = window.setTimeout(tick, 0);
    const timer = window.setInterval(tick, 1000);
    return () => { window.clearTimeout(first); window.clearInterval(timer); };
  }, []);
  return <div className="space-y-4">
    {canManage && <DwellLimits onDone={read.reload} />}
    <Message value={message} />
    <Section title="Die oven loading list" description="Load-by times follow the current press schedule and the approved minimum soak. All times are IST.">
      <button type="button" className={secondaryClass} onClick={() => void read.reload()} disabled={read.loading}>Refresh loading list</button>
      {read.error ? <Failure text={read.error} /> : !read.data ? <Loading what="die oven loads" /> : <>
        {read.data.rows.length ? read.data.rows.map(r => {
          const dwell = r.preheat_started_at && now ? Math.max(0, (now - Date.parse(r.preheat_started_at)) / 60000) : 0;
          const over = r.in_oven && r.max_oven_minutes !== null && dwell > r.max_oven_minutes;
          const late = r.load_by && Date.parse(r.load_by) < now && !r.in_oven && !["ready", "issued"].includes(r.status ?? "");
          const canLoad = r.preparation_id && r.max_oven_minutes !== null && ["prepared", "preheat_scheduled"].includes(r.status ?? "");
          return <article key={r.job_id} className="space-y-2 rounded-xl border border-neutral-200 p-3">
            <div className="flex flex-wrap justify-between gap-2">
              <div><h3 className="font-bold"><Link href={`/dies/${r.die_id}`} className="underline">{r.die_number}</Link> · {r.machine_name ?? "Press pending"}</h3>
                <p className="text-xs"><Link href={`/production/${r.job_id}`} className="underline">{r.job_number}</Link>{r.planned_start_at ? ` · Press slot ${timestamp(r.planned_start_at)}` : " · Press slot removed"}</p>
              </div>
              {r.in_oven ? <p role={over ? "alert" : undefined} className={`text-sm font-bold ${over ? "text-rose-700" : "text-emerald-800"}`}>
                {r.oven_reference} · {Math.floor(dwell)} min in oven{over ? " · Maximum dwell exceeded" : ""}
              </p> : <p className={`text-sm font-bold ${late ? "text-amber-800" : ""}`}>{r.load_by ? `Load by ${timestamp(r.load_by)}${late ? " · Overdue" : ""}` : "Preheat standard needed"}</p>}
            </div>
            <p className="text-xs text-neutral-600">{r.standard_name ?? "No approved standard"}{r.min_soak_minutes !== null && ` · Minimum soak ${r.min_soak_minutes} min`}{r.max_oven_minutes === null ? " · Maximum dwell unset" : ` · Maximum dwell ${r.max_oven_minutes} min`}</p>
            <Link href={r.preparation_id ? `/dies/preparation/${r.preparation_id}` : "/dies/preparation"} className="text-xs font-bold underline">{r.status ? `Preparation · ${r.status.replaceAll("_", " ")}` : "Open die preparation queue"}</Link>
            {canScan && (r.in_oven || canLoad) && <ScanForm key={`${r.job_id}:${r.status}`} row={r} onDone={read.reload} setMessage={setMessage} />}
          </article>;
        }) : <Empty>No dies require oven time in the next 14 days.</Empty>}
        <Pager page={page} total={read.data.total} onPage={setPage} />
      </>}
    </Section>
  </div>;
}

export function DieDwellHistory({ dieId }: { dieId: string }) {
  const read = useFsRead<Dwell[]>(rpc, "history", { die_id: dieId });
  return <Section title="Die oven history">
    {read.error ? <Failure text={read.error} /> : !read.data ? <Loading what="oven history" /> : read.data.length ? <ul className="divide-y">
      {read.data.map(r => <li className="space-y-0.5 py-2 text-sm" key={r.id}>
        <p><Link className="font-bold underline" href={`/production/${r.job_id}`}>{r.job_number}</Link> · {r.oven ?? "Oven unrecorded"} · {timestamp(r.unloaded_at)}</p>
        <p className={r.over_limit || !r.passed ? "font-semibold text-rose-700" : "text-neutral-600"}>
          {r.dwell_minutes === null ? "Dwell unrecorded" : `${r.dwell_minutes} min`}{r.max_oven_minutes !== null && ` / ${r.max_oven_minutes} min limit`}
          {r.temperature_c !== null && ` · ${r.temperature_c} °C`}{r.over_limit && " · Maximum dwell exceeded"}{!r.passed && " · Preheat failed"} · {r.actor_name}
        </p>
      </li>)}
    </ul> : <Empty>No recorded unloads for this die.</Empty>}
  </Section>;
}
