"use client";

import { useState, type FormEvent } from "react";
import Link from "next/link";
import { TOOL_KINDS, type ToolKind } from "@/lib/intelligence/press-planning";
import type { Option } from "@/lib/intelligence/options";
import { Empty, Failure, Loading, Message, Pager, Section, buttonClass, fsWrite, inputClass, numberOrUndefined, secondaryClass, useFsRead, type Note } from "./shared";

type Tool = {
  id: string; tool_code: string; kind: ToolKind; machine_name: string; total: number; since_inspection: number;
  installed_at: string; removed_at: string | null; last_inspected_at: string | null; inspection_pushes: number | null;
  inspection_days: number | null; replacement_pushes: number | null; due: "inspect" | "replace" | null; due_task_id: string | null;
  events: { kind: string; note: string; at: string; by: string }[];
};
const rpc = "fs_press_planning";
const date = new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeZone: "Asia/Kolkata" });

function ToolInstall({ presses, onDone, setMessage }: { presses: Option[]; onDone: () => Promise<void>; setMessage: (m: Note) => void }) {
  const [busy, setBusy] = useState(false);
  async function install(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const target = event.currentTarget;
    const data = new FormData(target);
    const time = String(data.get("installed_at") ?? "");
    setBusy(true);
    try {
      const saved = await fsWrite(rpc, "tools.install", {
        machine_id: data.get("machine_id"), code: data.get("code"), kind: data.get("kind"),
        installed_at: time ? new Date(`${time}+05:30`).toISOString() : undefined,
        inspection_pushes: numberOrUndefined(String(data.get("inspection_pushes"))),
        inspection_days: numberOrUndefined(String(data.get("inspection_days"))),
        replacement_pushes: numberOrUndefined(String(data.get("replacement_pushes"))),
        note: data.get("note")
      }, setMessage, "Tool installation recorded.");
      if (saved) { target.reset(); await onDone(); }
    } finally { setBusy(false); }
  }
  return <details className="rounded-2xl border bg-white p-4">
    <summary className="cursor-pointer font-bold">Record a tool installation</summary>
    <form onSubmit={install} className="mt-3 space-y-3">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <label className="min-w-0 text-xs font-bold">Press<select aria-label="Press" name="machine_id" className={inputClass} required>
          <option value="">Choose a press</option>{presses.map(p => <option key={p.id} value={p.id}>{p.label}</option>)}
        </select></label>
        <label className="min-w-0 text-xs font-bold">Tool type<select name="kind" className={inputClass} required>
          <option value="">Choose type</option>{Object.entries(TOOL_KINDS).map(([kind, label]) => <option key={kind} value={kind}>{label}</option>)}
        </select></label>
        <label className="min-w-0 text-xs font-bold">Tool code<input name="code" className={inputClass} required maxLength={60} /></label>
        <label className="min-w-0 text-xs font-bold">Installed at (IST)<input name="installed_at" className={inputClass} type="datetime-local" /></label>
        <label className="min-w-0 text-xs font-bold">Inspect after pushes<input name="inspection_pushes" className={inputClass} type="number" min={1} max={10000000} /></label>
        <label className="min-w-0 text-xs font-bold">Inspect after days<input name="inspection_days" className={inputClass} type="number" min={1} max={3650} /></label>
        <label className="min-w-0 text-xs font-bold">Replace after pushes<input name="replacement_pushes" className={inputClass} type="number" min={1} max={10000000} /></label>
        <label className="min-w-0 text-xs font-bold">Installation note<input name="note" className={inputClass} required minLength={5} maxLength={300} /></label>
      </div>
      <p className="text-xs text-neutral-600">Set at least one inspection interval. Leave installation time blank to record the current time.</p>
      <button className={buttonClass} type="submit" disabled={busy}>{busy ? "Saving…" : "Record installation"}</button>
    </form>
  </details>;
}

function ToolCard({ tool, canManage, onDone, setMessage }: { tool: Tool; canManage: boolean; onDone: () => Promise<void>; setMessage: (m: Note) => void }) {
  const [busy, setBusy] = useState(false);
  async function service(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const target = event.currentTarget;
    const action = (event.nativeEvent as SubmitEvent).submitter?.getAttribute("value");
    if (action !== "inspect" && action !== "remove") return;
    const note = new FormData(target).get("note");
    setBusy(true);
    try {
      const saved = await fsWrite(rpc, `tools.${action}`, { id: tool.id, note }, setMessage,
        action === "inspect" ? "Inspection recorded." : "Tool removal recorded.");
      if (saved) { target.reset(); await onDone(); }
    } finally { setBusy(false); }
  }
  return <article className="space-y-2 rounded-xl border border-neutral-200 p-3">
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div className="min-w-0"><h3 className="break-words font-bold">{tool.tool_code} · {TOOL_KINDS[tool.kind]}</h3><p className="text-xs text-neutral-600">{tool.machine_name} · Installed {date.format(new Date(tool.installed_at))}</p></div>
      <span className={`rounded-full px-2 py-1 text-xs font-semibold ${tool.due ? "bg-amber-100 text-amber-900" : "bg-neutral-100 text-neutral-800"}`}>
        {tool.removed_at ? "Removed" : tool.due === "replace" ? "Replacement due" : tool.due === "inspect" ? "Inspection due" : "Mounted"}
      </span>
    </div>
    <p className="text-sm"><strong>{tool.total}</strong> billets pushed since installation · {tool.since_inspection} since last inspection</p>
    <p className="text-xs text-neutral-600">
      {tool.inspection_pushes && `Inspect every ${tool.inspection_pushes} pushes`}
      {tool.inspection_days && `${tool.inspection_pushes ? " or " : "Inspect every "}${tool.inspection_days} days`}
      {tool.replacement_pushes && ` · Replace after ${tool.replacement_pushes} pushes`}
    </p>
    {tool.due_task_id && <Link className="text-sm font-bold underline" href={`/tasks/${tool.due_task_id}`}>Open service task</Link>}
    <details><summary className="cursor-pointer text-xs font-bold">Service history</summary>
      <ul className="divide-y text-xs">{tool.events.map(e => <li className="break-words py-2" key={`${e.at}:${e.kind}`}>{date.format(new Date(e.at))} · {e.kind} · {e.by} · {e.note}</li>)}</ul>
    </details>
    {canManage && !tool.removed_at && <details><summary className="cursor-pointer text-xs font-bold">Record inspection or removal</summary>
      <form onSubmit={service} className="mt-2 flex flex-wrap items-end gap-2">
        <label className="min-w-0 flex-1 text-xs font-bold">Service note<input name="note" className={inputClass} required minLength={5} maxLength={300} /></label>
        <button type="submit" value="inspect" className={secondaryClass} disabled={busy}>Record inspection</button>
        <button type="submit" value="remove" className={secondaryClass} disabled={busy}>Record removal</button>
      </form>
    </details>}
  </article>;
}

export function ToolingWorkspace({ presses, canManage }: { presses: Option[]; canManage: boolean }) {
  const [machine, setMachine] = useState("");
  const [search, setSearch] = useState("");
  const [history, setHistory] = useState(false);
  const [page, setPage] = useState(1);
  const [message, setMessage] = useState<Note>(null);
  const read = useFsRead<{ rows: Tool[]; total: number }>(rpc, "tools.list", { machine_id: machine || undefined, search: search.trim() || undefined, page, history });
  return <div className="space-y-4">
    {canManage && <ToolInstall presses={presses} setMessage={setMessage} onDone={read.reload} />}
    <Message value={message} />
    <Section title="Press tooling register">
      <div className="flex flex-wrap items-end gap-3">
        <label className="min-w-0 flex-1 text-xs font-bold">Find tool<input className={inputClass} maxLength={80} value={search} onChange={e => { setSearch(e.target.value); setPage(1); }} /></label>
        <label className="min-w-0 flex-1 text-xs font-bold">Filter by press<select className={inputClass} value={machine} onChange={e => { setMachine(e.target.value); setPage(1); }}>
          <option value="">All presses</option>{presses.map(p => <option key={p.id} value={p.id}>{p.label}</option>)}
        </select></label>
        <label className="flex min-h-10 items-center gap-2 text-sm"><input type="checkbox" checked={history} onChange={e => { setHistory(e.target.checked); setPage(1); }} /> Include removed tools</label>
      </div>
      {read.error ? <Failure text={read.error} /> : !read.data ? <Loading what="press tooling" /> : <>
        {read.data.rows.length ? <div className="grid gap-3 md:grid-cols-2">{read.data.rows.map(t => <ToolCard key={t.id} tool={t} canManage={canManage} onDone={read.reload} setMessage={setMessage} />)}</div>
          : <Empty>No matching tooling installations.</Empty>}
        <Pager page={page} total={read.data.total} onPage={setPage} />
      </>}
    </Section>
  </div>;
}
