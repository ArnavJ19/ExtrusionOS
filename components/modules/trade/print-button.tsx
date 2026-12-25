"use client";
import { useTradeContext } from "./kit";
export function PrintButton() { const { t } = useTradeContext(); return <button type="button" className="inline-flex min-h-11 items-center justify-center rounded-xl border border-slate-300 bg-white px-4 text-sm font-bold text-slate-950 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-600" onClick={() => window.print()}>{t("Print")}</button>; }
