"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { qty, when, words } from "@/lib/trade/model";
import { CommandForm, Field, Fold, Message, ScanBox, input, useCommand, useTradeContext } from "./kit";

type Row = Record<string, any>;
const SIZES = [["50x25", "50 x 25 mm roll"], ["75x50", "75 x 50 mm roll"], ["100x50", "100 x 50 mm roll"], ["a4", "A4 sheet, 10 labels"]] as const;
/** The code on a label, whether the link or the short code was read. */
const plain = (v: string) => { const x = v.trim().replace(/[?#].*$/, "").replace(/^.*\//, ""); return /-P\d+$/i.test(x) ? x.toUpperCase() : x; };
export function PieceActions({ lot, pieces }: { lot: { id: string; code: string; live: boolean; profile: boolean }; pieces: Row }) {
  const { can, t } = useTradeContext(), router = useRouter(), [gone, setGone] = useState<string[]>([]), here = useCommand(), away = useCommand(), [entry, setEntry] = useState(""), [range, setRange] = useState({ from: "1", to: "", size: "50x25" });
  if (!can("labels")) return <p className="rounded-2xl border border-slate-200 bg-white p-4 text-sm">{t("Your role can see the pieces but not change their codes.")}</p>;
  if (!lot.profile) return <p className="rounded-2xl border border-slate-200 bg-white p-4 text-sm">{t("Only the pieces of a section get a code of their own.")}</p>;
  const left: Row[] = pieces.left_with, print = `/api/ims/labels?pieces=${lot.id}&from=${range.from || 1}${range.to ? `&to=${range.to}` : ""}&size=${range.size}`;
  return <div className="space-y-3">
    {lot.live && Number(pieces.uncoded) > 0 ? <Fold title="Give each piece a code" open><p className="mb-3 text-sm">{t("{a} pieces have no code yet. The stock does not change.", { a: qty(pieces.uncoded) })}</p><CommandForm command="piece.code" fixed={{ lot_id: lot.id }} submit="Give the codes" onDone={() => router.refresh()} /></Fold> : null}
    {Number(pieces.coded) > 0 ? <Fold title="Print piece labels" open={Number(pieces.uncoded) === 0 && !left.length}><div className="grid gap-3 sm:grid-cols-3"><Field label="From piece"><input className={input} inputMode="numeric" value={range.from} onChange={e => setRange({ ...range, from: e.target.value.replace(/\D/g, "") })} /></Field><Field label="To piece" hint="At most 200 at once"><input className={input} inputMode="numeric" value={range.to} onChange={e => setRange({ ...range, to: e.target.value.replace(/\D/g, "") })} /></Field><Field label="Label size"><select className={input} value={range.size} onChange={e => setRange({ ...range, size: e.target.value })}>{SIZES.map(([a, b]) => <option key={a} value={a}>{t(b)}</option>)}</select></Field><a className="inline-flex min-h-11 items-center justify-center rounded-xl bg-slate-950 px-4 text-sm font-bold text-white" target="_blank" rel="noreferrer" href={print}>{t("Print labels")}</a></div></Fold> : null}
    {left.length ? <Fold title="Say which pieces left" open={Number(pieces.over) > 0}><div className="space-y-3"><Field label="They left with"><select className={input} value={entry} onChange={e => setEntry(e.target.value)}><option value="">{t("The latest entry")}</option>{left.map(x => <option key={x.id} value={x.id}>{`${x.document ?? t(words(x.type))} · ${when(x.at)} · ${qty(x.open)}`}</option>)}</select></Field>
      <ScanBox label="Scan or type a piece code" button="Add" onCode={v => { const c = plain(v); if (!c || gone.includes(c)) return false; setGone(g => [...g, c]); return true; }} />
      {gone.length ? <><ul className="flex flex-wrap gap-2 text-sm">{gone.map(c => <li key={c}><button type="button" className="min-h-11 rounded-xl border border-slate-300 px-3 font-semibold" aria-label={t("Remove {a}", { a: c })} onClick={() => setGone(g => g.filter(x => x !== c))}>{c.length > 40 ? c.slice(0, 40) : c} ×</button></li>)}</ul><Button type="button" className="min-h-11" disabled={away.busy} onClick={() => away.run("piece.out", { lot_id: lot.id, codes: gone, ...(entry ? { movement_id: entry } : {}) }, () => { setGone([]); setEntry(""); router.refresh(); })}>{t("Record {a} pieces as gone", { a: gone.length })}</Button></> : null}<Message value={away.message} /></div></Fold> : null}
    {lot.live ? <Fold title="Put a coded piece into this bundle"><p className="mb-3 text-sm">{t("For a piece that came back, moved here from a split bundle, or was named by mistake.")}</p><ScanBox label="Scan or type a piece code" button="Put here" busy={here.busy} result={here.message} onCode={v => { here.run("piece.place", { lot_id: lot.id, code: plain(v) }, () => router.refresh()); }} /><Message value={here.message} /></Fold> : null}
  </div>;
}
