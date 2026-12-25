"use client";
import { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { tradeCommandAction, tradeReadAction, type TradeAction } from "@/lib/actions/trade";
import { can as canDo, length, qty, scanCode, type TradeContext } from "@/lib/trade/model";
import { dbText } from "@/lib/trade/db-text";
import { checkText, tr, type TradeLang } from "@/lib/trade/text";
import { scanFeedback } from "@/lib/trade/feedback";
import type { Warning } from "@/lib/trade/live-checks";
import { OFFLINE_COMMANDS, packRead } from "@/lib/trade/offline";
import { useOffline } from "./offline-context";

export const input = "min-h-11 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-600 disabled:bg-slate-100";
export const box = "min-w-0 rounded-3xl border border-slate-200 bg-white p-4 sm:p-5";
export const note = "rounded-2xl border border-amber-200 bg-amber-50 p-3 text-sm font-semibold text-amber-950";

type Row = Record<string, any>;
type Ctx = Pick<TradeContext, "super" | "caps" | "sites" | "all_sites" | "sops" | "today" | "user_id"> & { lang: TradeLang; unit: string; /** This dealer sends nothing out without a scan. */ scan_rule: boolean };
const TradeCtx = createContext<Ctx | null>(null);
export function TradeProvider({ value, children }: { value: Ctx; children: ReactNode }) { return <TradeCtx.Provider value={value}>{children}</TradeCtx.Provider>; }
export function useTradeContext() {
  const c = useContext(TradeCtx), off = useOffline();
  if (!c) throw new Error("Dealer screens need their context");
  return { ...c, /** Every read and command names the dealer this page was opened for, so a second tab cannot post into another one. */
    read: async (x: { view: string; params: Row }): Promise<TradeAction> => {
      const kept = () => (off.pack ? packRead(off.pack, x.view, x.params, id => c.all_sites.find(s => s.id === id)?.name ?? "") : null) ?? { success: false as const, error: tr(c.lang, "This needs the connection. Try again when it returns.") };
      if (off.down) return kept(); try { return await tradeReadAction({ view: x.view, params: { ...(c.unit ? { unit_id: c.unit } : {}), ...x.params } }); } catch { off.lost(); return kept(); }
    }, can: (...caps: string[]) => canDo(c, ...caps), t: (text: string, vars?: Record<string, unknown>) => tr(c.lang, text, vars),
    /** What the database or the server answered, in the person's language. */ say: (text: string | null | undefined, typed = false) => dbText(c.lang, text, typed) };
}

/** Runs one command. The request key stays the same while the same entry is retried, so a slow network never posts twice. */
export function useCommand(onDone?: (data: any) => void) {
  const router = useRouter(), { unit, t } = useTradeContext(), off = useOffline(), state = useRef({ off, t }), [busy, start] = useTransition(), [message, setMessage] = useState<{ ok: boolean; text: string; hint?: string } | null>(null), key = useRef<{ body: string; id: string } | null>(null);
  useEffect(() => { state.current = { off, t }; });
  const run = useCallback((command: string, entry: Record<string, unknown>, done?: (data: any) => void) => {
    const payload = unit ? { unit_id: unit, ...entry } : entry;
    const body = `${command}:${JSON.stringify(payload)}`;
    if (key.current?.body !== body) key.current = { body, id: crypto.randomUUID() };
    const requestId = key.current.id; setMessage(null);
    start(async () => {
      const { off: o, t: say } = state.current, waits = Object.hasOwn(OFFLINE_COMMANDS, command);
      // A physical fact is kept on the device and sent later under the same key; anything that needs an answer waits for the connection.
      const keep = async () => { await o.hold(command, payload, requestId); key.current = null; setMessage({ ok: true, text: say("Kept on this device. It is sent when the connection returns.") }); (done ?? onDone)?.({ queued: true }); };
      if (o.down) { if (waits) await keep(); else setMessage({ ok: false, text: say("There is no connection, and this step needs one. Nothing was recorded.") }); return; }
      const r: TradeAction | null = await tradeCommandAction({ command, payload, requestId }).catch(() => null);
      if (!r) { if (waits) { o.lost(); await keep(); } else setMessage({ ok: false, text: say("The result is not confirmed. Try the same button again; it will not be recorded twice.") }); return; }
      if (!r.success) { setMessage({ ok: false, text: r.error, hint: r.hint }); return; }
      key.current = null; setMessage({ ok: true, text: r.data?.message ?? "Saved" }); (done ?? onDone)?.(r.data); router.refresh();
    });
  }, [router, onDone, unit]);
  return { run, busy, message, setMessage };
}
export function Message({ value }: { value: { ok: boolean; text: string } | null }) {
  const { say } = useTradeContext();
  return <div aria-live="polite">{value ? <p role={value.ok ? "status" : "alert"} className={`rounded-xl px-3 py-2 text-sm font-semibold ${value.ok ? "bg-emerald-50 text-emerald-900" : "bg-rose-50 text-rose-900"}`}>{say(value.text)}</p> : null}</div>;
}

export function Field({ label, children, hint, className = "" }: { label: string; children: ReactNode; hint?: string; className?: string }) {
  const { t } = useTradeContext();
  return <label className={`block min-w-0 text-sm font-semibold text-slate-800 ${className}`}><span className="mb-1 block">{t(label)}</span>{children}{hint ? <span className="mt-1 block text-xs font-normal text-slate-600">{t(hint)}</span> : null}</label>;
}

/** The mandatory checklist of an operation. The database refuses the command when a required line is missing. */
export function Checklist({ op, value, onChange }: { op: string; value: Record<string, boolean>; onChange: (v: Record<string, boolean>) => void }) {
  const { sops, lang, t } = useTradeContext(), sop = sops[op];
  if (!sop) return null;
  return <fieldset className="rounded-2xl border border-slate-200 bg-slate-50 p-3"><legend className="px-1 text-sm font-bold">{lang === "hi" && sop.title_hi ? sop.title_hi : sop.title}: {t("Checklist")}</legend>
    {sop.checklist.map(i => <label key={i.k} className="flex min-h-11 items-center gap-3 text-sm"><input type="checkbox" className="h-5 w-5 shrink-0" checked={Boolean(value[i.k])} onChange={e => onChange({ ...value, [i.k]: e.target.checked })} />{checkText(lang, op, i.k, i.label)}{sop.enforced && i.required !== false ? <span className="sr-only"> (required)</span> : null}</label>)}
    {sop.enforced ? null : <p className="text-xs text-slate-600">{t("Guidance only for this step.")}</p>}</fieldset>;
}
export const checklistDone = (sops: Ctx["sops"], op: string | undefined, v: Record<string, boolean>) => !op || !sops[op]?.enforced || sops[op].checklist.every(i => i.required === false || v[i.k]);

/** Search-as-you-type over a server view. Nothing is loaded until the person types or opens it. */
export function Finder({ view, params, label, placeholder, render, onPick, value, autoFocus, required }: { view: string; params?: Row; label: string; placeholder?: string; render: (r: Row) => ReactNode; onPick: (r: Row) => void; value?: string; autoFocus?: boolean; required?: boolean }) {
  const { t, say, read } = useTradeContext(), reader = useRef(read), id = useId(), [q, setQ] = useState(value ?? ""), [rows, setRows] = useState<Row[] | null>(null), [open, setOpen] = useState(false), [error, setError] = useState(""), [active, setActive] = useState(0), seq = useRef(0), more = JSON.stringify(params ?? {});
  useEffect(() => { reader.current = read; });
  useEffect(() => { setQ(value ?? ""); }, [value]);
  useEffect(() => {
    if (!open) return; const n = ++seq.current;
    const timer = setTimeout(async () => { const r = await reader.current({ view, params: { ...JSON.parse(more), search: q === value ? "" : q, size: 12 } }); if (n !== seq.current) return; if (r.success) { setRows(r.data.rows); setError(""); setActive(r.data.rows[0]?.match === "near" ? -1 : 0); } else setError(r.error); }, 220);
    return () => clearTimeout(timer);
  }, [q, open, view, more, value]);
  const pick = (r: Row) => { onPick(r); setOpen(false); };
  return <div className="relative min-w-0" onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false); }}>
    <label className="block text-sm font-semibold text-slate-800" htmlFor={id}>{t(label)}{required ? <span aria-hidden> *</span> : null}</label>
    <input id={id} className={`${input} mt-1`} role="combobox" aria-expanded={open} aria-controls={`${id}-list`} aria-autocomplete="list" autoComplete="off" autoFocus={autoFocus} placeholder={placeholder ? t(placeholder) : undefined} value={q}
      onFocus={e => { setOpen(true); e.target.select(); }} onChange={e => { setQ(e.target.value); setOpen(true); }}
      onKeyDown={e => { if (e.key === "ArrowDown") { e.preventDefault(); setActive(a => Math.min(a + 1, (rows?.length ?? 1) - 1)); } else if (e.key === "ArrowUp") { e.preventDefault(); setActive(a => Math.max(a - 1, 0)); } else if (e.key === "Enter" && open && rows?.[active]) { e.preventDefault(); pick(rows[active]); } else if (e.key === "Escape") setOpen(false); }} />
    {open ? <ul id={`${id}-list`} role="listbox" className="absolute z-30 mt-1 max-h-80 w-full min-w-64 overflow-y-auto rounded-xl border border-slate-200 bg-white p-1 shadow-lg">
      {error ? <li className="p-3 text-sm text-rose-800">{say(error)}</li> : rows === null ? <li className="p-3 text-sm text-slate-600">{t("Searching…")}</li> : rows.length === 0 ? <li className="p-3 text-sm text-slate-600">{t("Nothing matches.")}</li>
        : rows.map((r, i) => <li key={r.id ?? i} role="option" aria-selected={i === active}><button type="button" tabIndex={-1} className={`w-full rounded-lg px-3 py-2 text-left text-sm ${i === active ? "bg-sky-50" : "hover:bg-slate-50"}`} onMouseDown={e => e.preventDefault()} onClick={() => pick(r)}>{render(r)}</button></li>)}
    </ul> : null}
  </div>;
}
export type PickedProduct = { id: string; sku: string; name: string; kind: string; uom: string; finish: string | null; colour: string | null; kg_per_m: number | null; lengths: number[]; pieces_per_bundle: number | null; stock: { site_id: string; site: string; length_mm: number | null; free: number; location: string | null }[] };
export const ProductFinder = ({ onPick, value, kind, label = "Product", autoFocus }: { onPick: (p: PickedProduct) => void; value?: string; kind?: string; label?: string; autoFocus?: boolean }) => { const { t } = useTradeContext(); return <Finder view="products" params={kind ? { kind, recent: true } : { recent: true }} label={label} placeholder="Section number, name, series or alias" value={value} autoFocus={autoFocus} onPick={r => onPick(r as PickedProduct)}
    render={r => <>{r.match === "near" ? <span className="block text-xs font-bold text-amber-900">{t("Did you mean this?")}</span> : null}<span className="font-bold">{r.sku}</span> {r.name}{r.match === "other_name" ? <span className="text-xs text-sky-800"> · {t("other name")}</span> : r.recent ? <span className="text-xs text-sky-800"> · {t("used lately")}</span> : null}<span className="block text-xs text-slate-600">{[r.finish, r.colour, r.series].filter(Boolean).join(" · ")}{r.stock?.length ? ` · ${r.stock.slice(0, 3).map((s: Row) => `${s.site}: ${qty(s.free)}${s.length_mm ? ` x ${qty(s.length_mm)} mm` : ""}`).join(", ")}` : ` · ${t("no free stock")}`}</span></>} />; };
export const CustomerFinder = ({ onPick, value, label = "Customer", required }: { onPick: (c: Row) => void; value?: string; label?: string; required?: boolean }) =>
  <Finder view="customers" params={{ all: true, recent: true }} label={label} placeholder="Name, phone, GSTIN or city" value={value} required={required} onPick={onPick} render={r => <><span className="font-bold">{r.name}</span><span className="block text-xs text-slate-600">{[r.phone, r.city, r.gstin].filter(Boolean).join(" · ")}</span></>} />;
export const VendorFinder = ({ onPick, value, required }: { onPick: (c: Row) => void; value?: string; required?: boolean }) => <Finder view="vendors" label="Supplier" value={value} required={required} onPick={onPick} render={r => <><span className="font-bold">{r.name}</span><span className="block text-xs text-slate-600">{[r.city, r.phone].filter(Boolean).join(" · ")}</span></>} />;
export const LotFinder = ({ onPick, site, status = "free", value, label = "Bundle" }: { onPick: (l: Row) => void; site?: string; status?: string; value?: string; label?: string }) => { const { t } = useTradeContext(); return <Finder view="stock" params={{ ...(site ? { site_id: site } : {}), ...(status ? { status } : {}) }} label={label} placeholder="Bundle code, section or rack" value={value} onPick={onPick} render={r => <><span className="font-bold">{r.lot_code}</span> {r.sku}<span className="block text-xs text-slate-600">{r.length_mm ? `${length(r.length_mm)} · ` : ""}{t("{a} free of {b}", { a: qty(r.free), b: `${qty(r.qty)} ${r.uom}` })} · {r.location ?? t("no rack")} · {r.site}</span></>} />; };
export function SitePicker({ value, onChange, label = "Site", filter }: { value: string; onChange: (id: string) => void; label?: string; filter?: (s: Ctx["sites"][number]) => boolean }) {
  const { sites, t } = useTradeContext(), list = sites.filter(s => s.is_active && (!filter || filter(s)));
  return <Field label={label}><select className={input} required value={value} onChange={e => onChange(e.target.value)}><option value="">{t("Choose")}</option>{list.map(s => <option key={s.id} value={s.id}>{s.name}{s.closed_today ? ` (${t("closed today")})` : ""}</option>)}</select></Field>;
}
export const useDefaultSite = (filter?: (s: Ctx["sites"][number]) => boolean) => { const { sites } = useTradeContext(), list = sites.filter(s => s.is_active && (!filter || filter(s))); return useState(list.length === 1 ? list[0].id : ""); };

/** Shown while the person types. It never stops them. */
export function Warn({ value }: { value: Warning | null | undefined }) { const { t } = useTradeContext(); return value ? <p role="status" className="mt-1 text-sm font-semibold text-amber-900">{t(value.text, value.vars)}</p> : null; }
/** The camera of the device as a scanner. */
function Camera({ onCode }: { onCode: (code: string) => void }) {
  const { t } = useTradeContext(), [on, setOn] = useState(false), [error, setError] = useState(""), id = useId().replace(/:/g, ""), cb = useRef(onCode);
  useEffect(() => { cb.current = onCode; }, [onCode]);
  useEffect(() => {
    if (!on) return; let live = true, scanner: import("html5-qrcode").Html5QrcodeScanner | undefined;
    void import("html5-qrcode").then(({ Html5QrcodeScanner }) => { if (!live) return; scanner = new Html5QrcodeScanner(id, { fps: 8, qrbox: { width: 220, height: 220 } }, false); scanner.render(code => { setOn(false); cb.current(scanCode(code)); }, () => {}); }).catch(() => { if (live) setError("The camera could not start. Type the code instead."); });
    return () => { live = false; void scanner?.clear().catch(() => {}); };
  }, [on, id]);
  return <><button type="button" className="min-h-11 text-sm font-bold underline" onClick={() => { if (typeof navigator.mediaDevices?.getUserMedia !== "function") { setError("The camera needs a secure connection. Type the code instead."); return; } setError(""); setOn(!on); }}>{t(on ? "Close camera" : "Scan with camera")}</button>
    {on ? <div id={id} className="max-w-sm overflow-hidden rounded-xl" /> : null}{error ? <p role="alert" className="text-sm text-rose-800">{t(error)}</p> : null}</>;
}
/**
 * Camera, a USB or Bluetooth scanner that types, or the code by hand. The person hears and feels whether a scan was accepted:
 * `onCode` answers true or false, or, for a command, `result` brings the answer of the database.
 */
export function ScanBox({ onCode, label = "Scan or type the bundle code", autoFocus, busy, button = "Open", result }: { onCode: (code: string) => unknown; label?: string; autoFocus?: boolean; busy?: boolean; button?: string; result?: { ok: boolean } | null }) {
  const { t } = useTradeContext(), [value, setValue] = useState(""), waiting = useRef(false);
  useEffect(() => { if (result && waiting.current) { waiting.current = false; scanFeedback(result.ok); } }, [result]);
  const send = async (code: string) => { waiting.current = true; const ok = await onCode(code); if (typeof ok === "boolean") { waiting.current = false; scanFeedback(ok); } };
  const submit = () => { const v = scanCode(value); if (v) { setValue(""); void send(v); } };
  return <div className="space-y-2"><div className="flex min-w-0 items-end gap-2"><Field label={label} className="flex-1"><input className={input} value={value} autoFocus={autoFocus} autoComplete="off" autoCapitalize="characters" maxLength={400} onChange={e => setValue(e.target.value)} onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); submit(); } }} /></Field><Button type="button" className="min-h-11" disabled={busy || !value.trim()} onClick={submit}>{t(button)}</Button></div>
    <Camera onCode={code => void send(code)} /></div>;
}

export type FormField = { name: string; label: string; type?: "text" | "number" | "select" | "textarea" | "checkbox" | "date" | "product" | "customer" | "vendor" | "lot" | "site" | "doc" | "scan"; docType?: string; options?: readonly (readonly [string, string])[]; required?: boolean; hint?: string; initial?: string | boolean | number | null; wide?: boolean; step?: string; min?: number; max?: number; list?: boolean; shown?: string; show?: (v: Row) => boolean; /** A warning while the person types. */ warn?: (value: string, v: Row) => Warning | null };
/** One command as a small form: fields, its checklist, one button. Empty fields are left out unless `clearable`. */
export function CommandForm({ command, fixed, fields = [], op, submit, variant, confirm, onDone, transform, reset = true, clearable }: { command: string; fixed?: Row; fields?: FormField[]; op?: string; submit: string; variant?: "primary" | "secondary" | "danger"; confirm?: string; onDone?: (d: any) => void; transform?: (v: Row) => Row; reset?: boolean; clearable?: boolean }) {
  const { sops, t } = useTradeContext(), start = useMemo(() => Object.fromEntries(fields.map(f => [f.name, f.initial ?? (f.type === "checkbox" ? false : "")])), [fields]), [v, setV] = useState<Row>(start), [shown, setShown] = useState<Row>({}), [ticks, setTicks] = useState<Record<string, boolean>>({}), { run, busy, message } = useCommand(), scanned = useRef(false);
  useEffect(() => { if (message && scanned.current) scanFeedback(message.ok); }, [message]);
  const set = (k: string, x: unknown) => setV(o => ({ ...o, [k]: x })), visible = fields.filter(f => !f.show || f.show(v));
  const ready = checklistDone(sops, op, ticks) && visible.every(f => !f.required || f.type === "checkbox" || String(v[f.name] ?? "").trim());
  return <form className="grid min-w-0 gap-3 sm:grid-cols-2" onSubmit={e => {
    e.preventDefault(); if (confirm && !window.confirm(t(confirm))) return;
    let p: Row = { ...fixed }; for (const f of visible) { const x = v[f.name]; if (f.type === "checkbox") p[f.name] = Boolean(x); else if (String(x ?? "").trim() !== "") p[f.name] = f.list ? String(x).split(/[\s,]+/).filter(Boolean) : f.type === "number" ? Number(x) : String(x).trim(); else if (clearable) p[f.name] = null; }
    scanned.current = visible.some(f => f.type === "scan" && v[f.name]); if (transform) p = transform(p); if (op) p.sop = ticks;
    run(command, p, d => { if (reset) { setV(start); setShown({}); setTicks({}); } onDone?.(d); });
  }}>
    {visible.map(f => { const cls = f.wide || f.type === "textarea" ? "sm:col-span-2" : "";
      if (f.type === "product") return <div key={f.name} className={cls}><ProductFinder label={f.label} value={shown[f.name] ?? f.shown} onPick={p => { set(f.name, p.id); setShown(s => ({ ...s, [f.name]: p.sku })); }} /></div>;
      if (f.type === "customer") return <div key={f.name} className={cls}><CustomerFinder label={f.label} value={shown[f.name] ?? f.shown} onPick={p => { set(f.name, p.id); setShown(s => ({ ...s, [f.name]: p.name })); }} /></div>;
      if (f.type === "vendor") return <div key={f.name} className={cls}><VendorFinder value={shown[f.name] ?? f.shown} onPick={p => { set(f.name, p.id); setShown(s => ({ ...s, [f.name]: p.name })); }} /></div>;
      if (f.type === "lot") return <div key={f.name} className={cls}><LotFinder label={f.label} value={shown[f.name] ?? f.shown} onPick={p => { set(f.name, p.id); setShown(s => ({ ...s, [f.name]: p.lot_code })); }} /></div>;
      if (f.type === "doc") return <div key={f.name} className={cls}><Finder view="docs" params={{ doc_type: f.docType, status: "posted" }} label={f.label} value={shown[f.name] ?? f.shown} render={r => <><b>{r.doc_no}</b> {r.party} {r.source_ref ?? ""}</>} onPick={p => { set(f.name, p.id); setShown(s => ({ ...s, [f.name]: p.doc_no })); }} /></div>;
      if (f.type === "site") return <div key={f.name} className={cls}><SitePicker label={f.label} value={v[f.name] ?? ""} onChange={x => set(f.name, x)} /></div>;
      if (f.type === "checkbox") return <label key={f.name} className={`flex min-h-11 items-center gap-3 text-sm font-semibold ${cls}`}><input type="checkbox" className="h-5 w-5" checked={Boolean(v[f.name])} onChange={e => set(f.name, e.target.checked)} />{t(f.label)}</label>;
      if (f.type === "scan") return <div key={f.name} className={cls}><Field label={`${t(f.label)}${f.required ? " *" : ""}`} hint={f.hint}><input className={input} value={v[f.name] ?? ""} required={f.required} maxLength={400} autoComplete="off" autoCapitalize="characters" onChange={e => set(f.name, e.target.value)} onKeyDown={e => { if (e.key === "Enter") e.preventDefault(); }} /></Field><Camera onCode={code => set(f.name, code)} /></div>;
      const field = <Field key={f.name} label={`${t(f.label)}${f.required ? " *" : ""}`} hint={f.hint} className={cls}>{f.type === "select" ? <select className={input} value={v[f.name] ?? ""} required={f.required} onChange={e => set(f.name, e.target.value)}><option value="">{t("Choose")}</option>{f.options?.map(([a, b]) => <option key={a} value={a}>{t(b)}</option>)}</select>
        : f.type === "textarea" ? <textarea className={`${input} min-h-20`} value={v[f.name] ?? ""} required={f.required} maxLength={3000} onChange={e => set(f.name, e.target.value)} />
        : <input className={input} type={f.type === "number" ? "number" : f.type === "date" ? "date" : "text"} inputMode={f.type === "number" ? "decimal" : undefined} step={f.step ?? "any"} min={f.min} max={f.max} value={v[f.name] ?? ""} required={f.required} maxLength={500} onChange={e => set(f.name, e.target.value)} />}</Field>;
      return f.warn ? <div key={f.name} className={cls}>{field}<Warn value={f.warn(String(v[f.name] ?? ""), v)} /></div> : field; })}
    {op ? <div className="sm:col-span-2"><Checklist op={op} value={ticks} onChange={setTicks} /></div> : null}
    <div className="space-y-2 sm:col-span-2"><Button type="submit" variant={variant} className="min-h-11 w-full sm:w-auto" disabled={busy || !ready}>{busy ? t("Working…") : t(submit)}</Button><Message value={message} /></div>
  </form>;
}
/** A folded action, so a page shows what is there before what can be done to it. */
export function Fold({ title, children, open }: { title: string; children: ReactNode; open?: boolean }) { const { t } = useTradeContext(); return <details className="rounded-2xl border border-slate-200 bg-white" open={open}><summary className="min-h-11 cursor-pointer px-4 py-3 text-sm font-bold">{t(title)}</summary><div className="border-t border-slate-200 p-4">{children}</div></details>; }
