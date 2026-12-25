"use client";
import Link from "next/link";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { tradeCommandAction } from "@/lib/actions/trade";
import { length, qty } from "@/lib/trade/model";
import { placesFor, planPutaway, type Place, type WaitingLot } from "@/lib/trade/putaway";
import { Field, Message, input, useCommand, useTradeContext } from "./kit";
import { useOffline } from "./offline-context";

type Row = Record<string, any>;
type At = { id: string; location_id?: string | null; location?: string | null };
/** Moves one bundle and offers to put it back where it was. */
export function useMove(): { move: (lot: At, to: { location_id: string } | { location: string }, done?: () => void) => void; busy: boolean; message: { ok: boolean; text: string } | null; back: ReactNode } {
  const { t } = useTradeContext(), a = useCommand(), [was, setWas] = useState<{ lot: string; id: string; code: string } | null>(null);
  const move = (lot: At, to: Row, done?: () => void) => a.run("lot.move", { lot_id: lot.id, ...to }, d => { setWas(lot.location_id && !d?.queued ? { lot: lot.id, id: lot.location_id, code: lot.location ?? "" } : null); done?.(); });
  const undo = () => { if (was) a.run("lot.move", { lot_id: was.lot, location_id: was.id, reason: "Put back" }, () => setWas(null)); };
  return { move, busy: a.busy, message: a.message, back: was && a.message?.ok ? <Button type="button" variant="secondary" className="min-h-11" disabled={a.busy} onClick={undo}>{t("Put it back to {a}", { a: was.code })}</Button> : null };
}

/** Bundles that wait for a rack, each with a planned place. One button moves them all; every bundle is its own step with its own answer. */
export function PutAway({ rows, places, total, none }: { rows: Row[]; places: Row[]; total: number; none: ReactNode }) {
  const router = useRouter(), { t, say, unit } = useTradeContext(), off = useOffline(), lots = rows as unknown as WaitingLot[], racks = places as unknown as Place[], [list, setList] = useState(rows), [chosen, setChosen] = useState(() => planPutaway(lots, racks)), [done, setDone] = useState<Record<string, { ok: boolean; text: string }>>({}), [busy, setBusy] = useState(false), keys = useRef<Record<string, string>>({});
  const open = list.filter(l => !done[l.id]?.ok), ready = open.filter(l => chosen[l.id]), moved = list.length - open.length, now = list as unknown as WaitingLot[];
  const all = async () => {
    setBusy(true);
    for (const l of ready) {
      const to = chosen[l.id], key = keys.current[`${l.id}:${to}`] ??= crypto.randomUUID(), r = await tradeCommandAction({ command: "lot.move", payload: { ...(unit ? { unit_id: unit } : {}), lot_id: l.id, location_id: to }, requestId: key }).catch(() => null);
      setDone(d => ({ ...d, [l.id]: r ? r.success ? { ok: true, text: r.data?.message ?? "Saved" } : { ok: false, text: r.error } : { ok: false, text: "The result is not confirmed. Try the same button again; it will not be recorded twice." } }));
      if (!r) break;
    }
    setBusy(false); router.refresh();
  };
  const next = () => { setList(rows); setChosen(planPutaway(lots, racks)); setDone({}); };
  if (!list.length) return none;
  return <div className="space-y-3"><p className="text-sm">{t("{a} bundles wait for a rack. A place is planned for each; change it, or leave a bundle for later.", { a: qty(total) })}</p>
    <ul className="space-y-2">{list.map(l => { const d = done[l.id], fits = placesFor(l as unknown as WaitingLot, now.filter(x => !done[x.id]?.ok), racks, chosen); return <li key={l.id} className="grid gap-2 rounded-2xl border border-slate-200 p-3 text-sm sm:grid-cols-[minmax(0,1fr)_16rem] sm:items-center"><p className="min-w-0"><Link className="font-bold underline" href={`/ims/stock/${l.id}`}>{l.lot_code}</Link> {l.sku}<span className="block text-xs text-slate-600">{[l.finish, l.length_mm ? length(l.length_mm) : "", `${qty(l.qty)} ${l.uom}`, Number(l.kg) ? qty(l.kg, "kg") : "", l.location ? t("now at {a}", { a: l.location }) : t("no rack"), l.site].filter(Boolean).join(" · ")}</span></p>
      {d?.ok ? <Message value={d} /> : <div className="space-y-2"><Field label={t("Rack for {a}", { a: l.lot_code })}><select className={input} disabled={busy} value={chosen[l.id] ?? ""} onChange={e => { const to = e.target.value; setChosen(c => ({ ...c, [l.id]: to })); }}><option value="">{t(fits.length ? "Later" : "No rack has room for it")}</option>{fits.map(p => <option key={p.id} value={p.id}>{p.code}{p.capacity_bundles ? ` (${t("{a} of {b}", { a: qty(p.bundles), b: qty(p.capacity_bundles) })})` : ""}</option>)}</select></Field><Message value={d ?? null} /></div>}</li>; })}</ul>
    <div className="flex flex-wrap items-center gap-3" aria-live="polite">{ready.length ? <Button type="button" className="min-h-11" disabled={busy || off.down} onClick={() => void all()}>{busy ? t("Working…") : t("Put {a} bundles on their racks", { a: ready.length })}</Button> : null}{moved ? <span className="text-sm font-bold">{t("{a} of {b} are on their racks.", { a: moved, b: list.length })}</span> : null}{moved && !busy ? <Button type="button" variant="secondary" className="min-h-11" onClick={next}>{t(total ? "Show what is left" : "Done")}</Button> : null}{off.down ? <span className="text-sm">{say("There is no connection, and this step needs one. Nothing was recorded.")}</span> : null}</div></div>;
}

/** The bundles of one bin. Choose one, then the bin it goes to; with a mouse it can be dragged there. */
export function BinBundles({ bin, carry, onCarry }: { bin: Row; carry: Row | null; onCarry: (lot: Row | null) => void }) {
  const { t, read } = useTradeContext(), load = useRef(read), [rows, setRows] = useState<Row[] | null>(null), [total, setTotal] = useState(0); useEffect(() => { load.current = read; });
  useEffect(() => { let live = true; void load.current({ view: "stock", params: { group: "lot", location_id: bin.id, size: 25 } }).then(r => { if (live) { setRows(r.success ? r.data.rows : []); setTotal(r.success ? r.data.total : 0); } }); return () => { live = false; }; }, [bin.id, bin.bundles]);
  if (!rows?.length) return null;
  return <div className="mt-3"><p className="font-bold">{t("Move a bundle")}</p><ul className="divide-y divide-slate-100">{rows.map(l => <li key={l.id} draggable onDragStart={e => { e.dataTransfer.setData("text/plain", l.id); e.dataTransfer.effectAllowed = "move"; onCarry(l); }} className="flex flex-wrap items-center justify-between gap-2 py-1"><span><Link className="font-bold underline" href={`/ims/stock/${l.id}`}>{l.lot_code}</Link> {l.sku} · {l.length_mm ? `${length(l.length_mm)} · ` : ""}{qty(l.qty)}</span><button type="button" aria-pressed={carry?.id === l.id} className={`min-h-11 rounded-xl px-3 font-bold underline ${carry?.id === l.id ? "bg-slate-950 text-white" : ""}`} onClick={() => onCarry(carry?.id === l.id ? null : l)}>{t(carry?.id === l.id ? "Do not move" : "Move")}</button></li>)}</ul>{total > rows.length ? <p className="text-xs text-slate-600">{t("The first {a} of {b} bundles.", { a: rows.length, b: total })}</p> : null}</div>;
}
