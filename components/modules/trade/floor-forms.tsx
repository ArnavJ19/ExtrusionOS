"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { length, qty, statusTone, words } from "@/lib/trade/model";
import { scanFeedback } from "@/lib/trade/feedback";
import { AUDIT_RESULTS, MOST_CODES, PROBLEM_KINDS, rackHit } from "@/lib/trade/floor";
import { CommandForm, Field, Message, ScanBox, SitePicker, box, input, note, useCommand, useDefaultSite, useTradeContext } from "./kit";

type Row = Record<string, any>;
type Seen = { code: string; result: "found" | "misplaced" | "unknown"; lot_code?: string; id?: string; location?: string | null; site?: string; sku?: string };

/** Scan the rack, then every bundle on it. The database compares again when the audit is saved, and changes no stock. */
export function RackAudit({ rack: first }: { rack: string }) {
  const { t, say, read } = useTradeContext(), reader = useRef(read), [rack, setRack] = useState<Row | null>(null), [seen, setSeen] = useState<Seen[]>([]), [error, setError] = useState(""), [busy, setBusy] = useState(false), [done, setDone] = useState<Row | null>(null), [empty, setEmpty] = useState(false), save = useCommand(), move = useCommand(), [moving, setMoving] = useState("");
  useEffect(() => { reader.current = read; });
  const open = async (id: string) => { setBusy(true); const r = await reader.current({ view: "audit.rack", params: { location_id: id } }); setBusy(false); if (!r.success) { setError(say(r.error)); return false; } setRack(r.data); setSeen([]); setError(""); setEmpty(false); return true; };
  const start = useRef(open); useEffect(() => { start.current = open; });
  useEffect(() => { if (first) void start.current(first); }, [first]);
  const scan = async (code: string) => {
    if (!rack) { setBusy(true); const r = await read({ view: "scan", params: { code } }); setBusy(false); if (!r.success) { setError(say(r.error)); return false; } if (r.data.kind !== "location") { setError(t("Scan the label of the rack first.")); return false; } return open(r.data.id); }
    const hit = rackHit(rack.expected as { id: string; lot_code: string; tokens: string[]; sku: string; bin: string | null }[], code); if (seen.some(x => x.code.toUpperCase() === code.toUpperCase() || (hit && x.id === hit.id))) { setError(t("{a} was scanned already.", { a: hit?.lot_code ?? code })); return true; }
    if (seen.length >= MOST_CODES) { setError(t("One audit holds {a} codes. Save this one first.", { a: MOST_CODES })); return false; }
    if (hit) { setError(""); setSeen(x => [{ code: hit.lot_code, result: "found", lot_code: hit.lot_code, id: hit.id, sku: hit.sku, location: hit.bin }, ...x]); return true; }
    setBusy(true); const r = await read({ view: "scan", params: { code } }); setBusy(false); if (!r.success) { setError(say(r.error)); return false; }
    if (r.data.kind === "location") { setError(r.data.id === rack.id ? t("This rack is open already. Scan its bundles.") : t("Finish the audit of {a} first.", { a: rack.code })); return false; }
    if (r.data.kind === "lot" && seen.some(x => x.id === r.data.id)) { setError(t("{a} was scanned already.", { a: r.data.lot_code })); return true; }
    setError(""); setSeen(x => [r.data.kind === "lot" ? { code: r.data.lot_code, result: "misplaced", lot_code: r.data.lot_code, id: r.data.id, sku: r.data.sku, location: r.data.location, site: r.data.site } : { code, result: "unknown" }, ...x]); return false;
  };
  const here = seen.filter(x => x.result === "found"), odd = seen.filter(x => x.result !== "found");
  if (done) return <section className={`${box} space-y-3`}><h2 className="text-lg font-bold">{t("Audit {a} of {b} is saved", { a: done.audit_no, b: done.location })}</h2><AuditTotals a={done} />{done.missing ? <p className={note}>{t("The store manager has a task for each missing bundle.")}</p> : null}<p className="flex flex-wrap gap-3"><Link className="inline-flex min-h-11 items-center font-bold underline" href={`/ims/audits/${done.id}`}>{t("Open the audit")}</Link><Button type="button" className="min-h-11" onClick={() => { setDone(null); setRack(null); setSeen([]); }}>{t("Audit the next rack")}</Button></p></section>;
  return <div className="space-y-4"><section className={`${box} space-y-3`}><h2 className="font-bold">{rack ? t("Rack {a}, {b}", { a: rack.code, b: rack.site }) : t("Scan the rack")}</h2><ScanBox key={rack?.id ?? "rack"} autoFocus busy={busy} label={rack ? "Scan or type the bundle code" : "Scan or type the rack code"} button={rack ? "Add" : "Open"} onCode={scan} /><div aria-live="polite">{error ? <p className="rounded-xl bg-amber-50 p-3 text-sm font-semibold text-amber-950">{error}</p> : null}</div></section>
    {rack ? <><section className={`${box} space-y-3`}><h2 className="font-bold">{t("{a} of {b} bundles found", { a: here.length, b: rack.expected.length })}</h2>{rack.expected.length ? <ul className="grid gap-1 text-sm sm:grid-cols-2">{rack.expected.map((l: Row) => { const ok = here.some(x => x.id === l.id); return <li key={l.id} className={`flex items-center justify-between gap-2 rounded-xl border p-2 ${ok ? "border-emerald-300 bg-emerald-50" : "border-slate-200"}`}><span><b>{l.lot_code}</b> {l.sku}<span className="block text-xs text-slate-600">{[l.length_mm ? length(l.length_mm) : "", l.bin].filter(Boolean).join(" · ")}</span></span><span className="font-bold">{ok ? t("Found") : t("Not scanned")}</span></li>; })}</ul> : <p className="text-sm">{t("The system has no bundle on this rack.")}</p>}</section>
      {odd.length ? <section className={`${box} space-y-3`}><h2 className="font-bold">{t("Not expected here")}</h2><ul className="divide-y divide-slate-100 text-sm">{odd.map(x => <li key={x.code} className="flex flex-wrap items-center justify-between gap-2 py-2"><span><b>{x.code}</b> {x.sku}<span className="block">{x.result === "unknown" ? t("The system does not know this label.") : t("The system has it at {a}, {b}.", { a: x.location ?? t("no rack"), b: x.site })}</span></span>{x.result === "misplaced" && x.site === rack.site ? <Button type="button" variant="secondary" className="min-h-11" disabled={move.busy} onClick={() => { setMoving(x.code); move.run("lot.move", { lot_id: x.id, location_id: rack.id }, () => { scanFeedback(true); setSeen(s => s.map(y => y.id === x.id ? { ...y, result: "found", location: rack.code } : y)); setRack(r => r && { ...r, expected: [...r.expected, { id: x.id, lot_code: x.code, tokens: [], sku: x.sku }] }); }); }}>{t("Move here")}</Button> : null}</li>)}</ul>{moving ? <Message value={move.message} /> : null}</section> : null}
      <section className={`${box} space-y-3`}>{seen.length ? null : <label className="flex min-h-11 items-center gap-3 text-sm font-semibold"><input type="checkbox" className="h-5 w-5" checked={empty} onChange={e => setEmpty(e.target.checked)} />{t("I looked, and this rack is empty")}</label>}<p className="text-sm">{t("Saving changes no stock. Bundles that were not scanned are saved as missing.")}</p><p className="flex flex-wrap gap-3"><Button type="button" className="min-h-12" disabled={save.busy || (!seen.length && !empty)} onClick={() => save.run("audit.rack", { location_id: rack.id, codes: seen.map(x => x.code), ...(seen.length ? {} : { empty: true }) }, setDone)}>{save.busy ? t("Working…") : t("Save the audit")}</Button><button type="button" className="min-h-11 text-sm font-bold underline" onClick={() => { setRack(null); setSeen([]); setError(""); }}>{t("Leave this rack")}</button></p><Message value={save.message} /></section></> : null}</div>;
}
export function AuditTotals({ a }: { a: Row }) {
  const { t } = useTradeContext();
  return <ul className="grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">{AUDIT_RESULTS.map(([k, label, tone]) => <li key={k} className={`rounded-2xl p-3 ${Number(a[k]) ? tone : "bg-slate-50 text-slate-700"}`}><b className="block text-2xl tabular-nums">{qty(a[k])}</b>{t(label)}</li>)}</ul>;
}
export const ResultMark = ({ value }: { value: string }) => { const { t } = useTradeContext(), r = AUDIT_RESULTS.find(x => x[0] === value); return <span className={`inline-flex rounded-full px-2.5 py-1 text-xs font-bold ${r?.[2] ?? statusTone(value)}`}>{t(r?.[1] ?? words(value))}</span>; };

/** A problem with a bundle, a delivery or the site. The photo is added on the next page, where the report already stands. */
export function ProblemForm({ lot, doc }: { lot?: Row; doc?: Row }) {
  const { t, read, say } = useTradeContext(), router = useRouter(), [site, setSite] = useDefaultSite(), [found, setFound] = useState<Row | null>(lot ?? null), [error, setError] = useState(""), [kind, setKind] = useState(""), [text, setText] = useState(""), { run, busy, message } = useCommand(d => router.push(`/ims/problems/${d.id}`));
  const scan = async (code: string) => { const r = await read({ view: "scan", params: { code } }); if (!r.success || r.data.kind !== "lot") { setError(r.success ? t("That is not a bundle.") : say(r.error)); return false; } setError(""); setFound({ id: r.data.id, lot_code: r.data.lot_code, sku: r.data.sku, site: r.data.site }); return true; };
  const about = found ? { lot_id: found.id } : doc ? { doc_id: doc.id } : { site_id: site };
  return <form className={`${box} mx-auto max-w-xl space-y-4`} onSubmit={e => { e.preventDefault(); run("problem.report", { kind, ...(text.trim() ? { note: text } : {}), ...about }); }}>
    {found ? <p className="flex items-center justify-between gap-3 rounded-2xl border border-slate-200 p-3 text-sm"><span><b>{found.lot_code}</b> {found.sku}<span className="block text-slate-600">{found.site}</span></span>{lot ? null : <button type="button" className="min-h-11 font-bold underline" onClick={() => setFound(null)}>{t("Remove")}</button>}</p>
      : doc ? <p className="rounded-2xl border border-slate-200 p-3 text-sm"><b>{doc.doc_no}</b><span className="block text-slate-600">{doc.site}</span></p>
      : <><ScanBox label="Bundle, if it is about one" button="Add" onCode={scan} />{error ? <p role="alert" className="text-sm font-semibold text-rose-800">{error}</p> : null}<SitePicker value={site} onChange={setSite} /></>}
    <fieldset><legend className="mb-2 text-sm font-semibold">{t("What is wrong?")}</legend><div className="grid grid-cols-2 gap-2">{PROBLEM_KINDS.map(([k, label]) => <label key={k} className={`flex min-h-14 cursor-pointer items-center gap-3 rounded-2xl border p-3 text-sm font-bold ${kind === k ? "border-slate-950 bg-slate-950 text-white" : "border-slate-300 bg-white"}`}><input type="radio" name="kind" className="h-5 w-5" value={k} checked={kind === k} onChange={() => setKind(k)} />{t(label)}</label>)}</div></fieldset>
    <Field label={kind === "other" ? "Describe it *" : "Describe it"}><textarea className={`${input} min-h-24`} maxLength={500} value={text} onChange={e => setText(e.target.value)} /></Field>
    <p className="text-sm">{t("The store manager is told at once. The stock does not change. A photo can be added on the next page.")}</p>
    <Button type="submit" className="min-h-12 w-full" disabled={busy || !kind || (kind === "other" && text.trim().length < 5) || (!found && !doc && !site)}>{busy ? t("Working…") : t("Send the report")}</Button><Message value={message} /></form>;
}
/** The store manager closes a report with what was done. */
export function SettleProblem({ alert }: { alert: string }) { return <CommandForm command="alert.resolve" fixed={{ id: alert }} submit="Close the report" fields={[{ name: "resolution", label: "What was done", required: true, wide: true }]} />; }
/** Two ways to close, both with a note: what was seen decides nothing by itself. */
export function FlagForm({ id }: { id: string }) {
  const { t } = useTradeContext(), [text, setText] = useState(""), { run, busy, message } = useCommand(), send = (status: string) => run("flag.decide", { id, status, note: text }), short = text.trim().length < 5;
  return <div className="mt-3 space-y-2"><Field label="What you found" hint={t("At least 5 characters")}><input className={input} maxLength={500} value={text} onChange={e => setText(e.target.value)} /></Field><p className="flex flex-wrap gap-2"><Button type="button" className="min-h-11" disabled={busy || short} onClick={() => send("reviewed")}>{t("Reviewed")}</Button><Button type="button" variant="secondary" className="min-h-11" disabled={busy || short} onClick={() => send("dismissed")}>{t("Not a problem")}</Button></p><Message value={message} /></div>;
}
