"use client";

// FS-60: daily safety checks — the furnace (charge dry, tools preheated...), each press and the other areas. One big
// OK / Not OK / N/A per point; a Not OK needs a word on what is wrong and immediately raises a task and an alert for the
// supervisor. Sent through the offline queue, so a check done without signal is kept and sent once.
import { useCallback, useEffect, useState } from "react";
import type { FloorLanguage, FloorPair } from "@/lib/i18n/floor";
import { indianDateTime } from "@/lib/floor/shop-floor";
import { useOfflineQueue } from "@/components/modules/offline/offline-queue";
import { OfflineQueuePanel } from "@/components/modules/offline/offline-core";
import { Bi, BigButton, Flash, cacheRead, floorCall, signal } from "./floor-kit";

export type CheckItem = { key: string; en: string; hi: string };
export type Template = { id: string; code: string; area_kind: "furnace" | "press" | "general"; title: string; title_hi: string | null; items: CheckItem[] };
export type TodayCheck = { template_id: string; code: string; area_kind: string; title: string; title_hi: string | null; machine_id: string | null; machine_name: string | null;
  run: { id: string; done_by: string; done_at: string; failed_count: number } | null };

export function useChecklists(cacheKey: string) {
  const [today, setToday] = useState<TodayCheck[] | null>(null);
  const [templates, setTemplates] = useState<Template[]>([]);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    const [a, b] = await Promise.all([floorCall<{ checks: TodayCheck[] }>("checklist_today"), floorCall<{ templates: Template[] }>("checklist_templates")]);
    if (a.success) { setToday(cacheRead(`${cacheKey}:today`, a.data.checks)); setError(null); } else setError(a.error);
    if (b.success) setTemplates(cacheRead(`${cacheKey}:templates`, b.data.templates) ?? b.data.templates);
  }, [cacheKey]);
  useEffect(() => {
    setToday(x => x ?? cacheRead<TodayCheck[]>(`${cacheKey}:today`)); setTemplates(x => x.length ? x : cacheRead<Template[]>(`${cacheKey}:templates`) ?? []);
    void load();
  }, [load, cacheKey]);
  return { today, templates, error, reload: load };
}

const label = (lang: FloorLanguage, bilingual: boolean, en: string, hi: string | null) => {
  const main = lang === "hi" && hi ? hi : en, other = lang === "hi" ? en : hi;
  return { main, other: bilingual && other && other !== main ? other : null };
};

export function ChecklistList({ t, lang, bilingual, checks, onOpen }: { t: FloorPair; lang: FloorLanguage; bilingual: boolean; checks: TodayCheck[]; onOpen: (c: TodayCheck) => void }) {
  return <div className="grid gap-3">{checks.map(c => <button key={`${c.template_id}:${c.machine_id ?? "-"}`} type="button" onClick={() => onOpen(c)} disabled={!!c.run}
    className={`floor-btn flex min-h-16 items-center justify-between gap-3 rounded-2xl border-2 px-4 py-3 text-left disabled:cursor-default ${c.run ? (c.run.failed_count ? "border-rose-400 bg-rose-50" : "border-emerald-400 bg-emerald-50") : "border-amber-400 bg-white"}`}>
    <span className="min-w-0"><span className="block text-lg font-black"><Bi start {...label(lang, bilingual, c.title, c.title_hi)} /></span>{c.machine_name ? <span className="block font-bold text-slate-700">{c.machine_name}</span> : null}
      {c.run ? <span className="block text-sm text-slate-600">{t("sf.chk.doneBy", { name: c.run.done_by, at: indianDateTime(c.run.done_at) }).main}</span> : null}</span>
    <span className={`shrink-0 rounded-full px-3 py-1 text-sm font-black ${c.run ? (c.run.failed_count ? "bg-rose-600 text-white" : "bg-emerald-600 text-white") : "bg-amber-500 text-slate-950"}`}>
      {c.run ? (c.run.failed_count ? `${c.run.failed_count} ✕` : "✓") : t("sf.checkPending").main}</span>
  </button>)}</div>;
}

export function ChecklistRun({ t, lang, bilingual, companyId, userId, check, template, operatorToken, onDone, onBack }: {
  t: FloorPair; lang: FloorLanguage; bilingual: boolean; companyId: string; userId: string; check: TodayCheck; template: Template; operatorToken?: string; onDone: () => void; onBack: () => void;
}) {
  const queue = useOfflineQueue(companyId, userId);
  const [answers, setAnswers] = useState<Record<string, "ok" | "not_ok" | "na">>({}); const [notes, setNotes] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false); const [result, setResult] = useState<{ tone: "ok" | "fail" | "queued"; text: string } | null>(null);
  const [finished, setFinished] = useState(false);
  const complete = template.items.every(i => answers[i.key] && (answers[i.key] !== "not_ok" || (notes[i.key] ?? "").trim().length >= 3));
  async function submit() {
    if (!complete) { signal("fail"); setResult({ tone: "fail", text: t("sf.chk.answerAll").main }); return; }
    setBusy(true);
    const outcome = await queue.submit({ rpc: "ap_floor", command: "checklist_submit", label: `Safety check: ${template.title}${check.machine_name ? ` (${check.machine_name})` : ""}`, payload: {
      request_id: crypto.randomUUID(), template_id: template.id, ...(check.machine_id ? { machine_id: check.machine_id } : {}), answers,
      notes: Object.fromEntries(Object.entries(notes).filter(([k, v]) => answers[k] === "not_ok" && v.trim()).map(([k, v]) => [k, v.trim()])), ...(operatorToken ? { operator_token: operatorToken } : {}) } });
    setBusy(false);
    if (outcome.kind === "applied") { const d = outcome.data as { failed_count: number }; signal(d.failed_count ? "fail" : "ok");
      setResult({ tone: d.failed_count ? "fail" : "ok", text: d.failed_count ? t("sf.chk.failed", { n: d.failed_count }).main : t("sf.chk.allOk").main }); setFinished(true); onDone(); }
    else if (outcome.kind === "retry") { signal("queued"); setResult({ tone: "queued", text: t("sf.chk.queued").main }); setFinished(true); }
    else { signal("fail"); setResult({ tone: "fail", text: outcome.message }); }
  }
  return <div className="space-y-4">
    <div className="flex items-center justify-between gap-3"><h2 className="text-2xl font-black"><Bi start {...label(lang, bilingual, template.title, template.title_hi)} /></h2>{check.machine_name ? <span className="rounded-full bg-slate-950 px-3 py-1 font-black text-white">{check.machine_name}</span> : null}</div>
    <p className="text-slate-700">{t("sf.chk.help").main}</p>
    {!finished ? <ol className="space-y-3">{template.items.map((item, n) => <li key={item.key} className={`space-y-2 rounded-2xl border-2 p-3 ${answers[item.key] === "not_ok" ? "border-rose-500 bg-rose-50" : answers[item.key] ? "border-emerald-400 bg-white" : "border-slate-200 bg-white"}`}>
      <p className="text-lg font-bold">{n + 1}. <Bi start {...label(lang, bilingual, item.en, item.hi)} /></p>
      <div className="grid grid-cols-3 gap-2">
        <BigButton tone={answers[item.key] === "ok" ? "green" : "light"} pressed={answers[item.key] === "ok"} onClick={() => setAnswers(a => ({ ...a, [item.key]: "ok" }))}><Bi {...t("sf.chk.ok")} /></BigButton>
        <BigButton tone={answers[item.key] === "not_ok" ? "red" : "light"} pressed={answers[item.key] === "not_ok"} onClick={() => setAnswers(a => ({ ...a, [item.key]: "not_ok" }))}><Bi {...t("sf.chk.notOk")} /></BigButton>
        <BigButton tone={answers[item.key] === "na" ? "dark" : "light"} pressed={answers[item.key] === "na"} onClick={() => setAnswers(a => ({ ...a, [item.key]: "na" }))}><Bi {...t("sf.chk.na")} /></BigButton>
      </div>
      {answers[item.key] === "not_ok" ? <label className="block font-bold">{t("sf.chk.whatWrong").main}<input className="form-input mt-1 min-h-12 text-lg" maxLength={300} value={notes[item.key] ?? ""} onChange={e => setNotes(x => ({ ...x, [item.key]: e.target.value }))} /></label> : null}
    </li>)}</ol> : null}
    {result ? <Flash tone={result.tone}>{result.text}</Flash> : null}
    <OfflineQueuePanel queue={queue} what="checks" lang={lang} />
    <div className="grid grid-cols-2 gap-3">
      <BigButton tone="light" onClick={onBack}><Bi {...t("sf.back")} /></BigButton>
      {!finished ? <BigButton tone="green" disabled={busy} onClick={() => void submit()}><Bi {...t("sf.chk.submit")} /></BigButton> : <span />}
    </div>
  </div>;
}
