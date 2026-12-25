"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { ClipboardList, Layers, Megaphone, PackageCheck, PackageSearch, ScanLine, Search, Send, ShoppingCart, type LucideIcon } from "lucide-react";
import { scanFeedback, scanSound, setScanSound } from "@/lib/trade/feedback";
import type { FloorJob } from "@/lib/trade/floor";
import { useTradeContext } from "./kit";

const ICON: Record<string, LucideIcon> = { scan: ScanLine, receive: PackageCheck, racks: Layers, sell: ShoppingCart, pick: ClipboardList, send: Send, find: Search, missing: PackageSearch, report: Megaphone }, HOME = "ims-home", LEFT = "ims-floor-left";
const keep = (area: "localStorage" | "sessionStorage", key: string, value: string) => { try { window[area].setItem(key, value); } catch { /* storage blocked: nothing is remembered */ } };
const kept = (area: "localStorage" | "sessionStorage", key: string) => { try { return window[area].getItem(key); } catch { return null; } };

/** Large buttons for a phone at the rack. The two choices belong to this device. */
export function FloorHome({ jobs }: { jobs: FloorJob[] }) {
  const { t } = useTradeContext(), [home, setHome] = useState(false), [sound, setSound] = useState(true);
  useEffect(() => { setHome(kept("localStorage", HOME) === "floor"); setSound(scanSound()); }, []);
  return <div className="mx-auto max-w-xl space-y-4"><ul className="grid grid-cols-2 gap-3">{jobs.map(j => { const Icon = ICON[j.key] ?? ScanLine; return <li key={j.key}><Link href={j.href} className="relative flex min-h-32 flex-col items-center justify-center gap-2 rounded-3xl border-2 border-slate-200 bg-white p-4 text-center text-lg font-bold text-slate-950 active:bg-sky-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-600"><Icon className="h-9 w-9 text-sky-700" aria-hidden />{t(j.label)}{j.count > 0 ? <span className="absolute right-3 top-3 min-w-8 rounded-full bg-rose-700 px-2 py-1 text-sm font-bold text-white">{j.count}<span className="sr-only"> {t("waiting")}</span></span> : null}</Link></li>; })}</ul>
    <div className="space-y-1 rounded-3xl border border-slate-200 bg-white p-4 text-sm font-semibold"><label className="flex min-h-11 items-center gap-3"><input type="checkbox" className="h-5 w-5" checked={sound} onChange={e => { setSound(e.target.checked); setScanSound(e.target.checked); if (e.target.checked) scanFeedback(true); }} />{t("Sound after each scan on this device")}</label><label className="flex min-h-11 items-center gap-3"><input type="checkbox" className="h-5 w-5" checked={home} onChange={e => { setHome(e.target.checked); keep("localStorage", HOME, e.target.checked ? "floor" : "full"); }} />{t("Always open this page on this device")}</label>
      <Link className="inline-flex min-h-11 items-center underline" href="/ims" onClick={() => keep("sessionStorage", LEFT, "1")}>{t("Open the full menu")}</Link></div></div>;
}
/** On the first page: a device that chose floor mode goes there, unless the person just left it. */
export function FloorFirst() { const router = useRouter(); useEffect(() => { if (kept("localStorage", HOME) === "floor" && kept("sessionStorage", LEFT) !== "1") router.replace("/ims/floor"); }, [router]); return null; }
