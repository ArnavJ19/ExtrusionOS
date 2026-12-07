"use client";

// FS-60: incident and near-miss report from any phone in under a minute: tap what happened and how serious, say where,
// speak or type the description, send. The report goes through the offline queue (sent once); after it is recorded a
// photo or voice note can be added straight away (FS-87).
import { useState } from "react";
import { INCIDENT_KINDS, SEVERITIES, type IncidentKind } from "@/lib/floor/shop-floor";
import type { FloorKey, FloorPair } from "@/lib/i18n/floor";
import { DictationTextarea } from "@/components/ui/voice-input";
import { useOfflineQueue } from "@/components/modules/offline/offline-queue";
import { OfflineQueuePanel } from "@/components/modules/offline/offline-core";
import type { FloorLanguage } from "@/lib/i18n/floor";
import { Bi, BigButton, Flash, signal } from "./floor-kit";
import { MediaCapture } from "./media-capture";

type Machine = { id: string; name: string };

export function IncidentReport({ t, lang, companyId, userId, machines, defaultArea = "", defaultMachine = null, operatorToken }: {
  t: FloorPair; lang: FloorLanguage; companyId: string; userId: string; machines: Machine[]; defaultArea?: string; defaultMachine?: string | null; operatorToken?: string;
}) {
  const queue = useOfflineQueue(companyId, userId);
  const [kind, setKind] = useState<IncidentKind | null>(null); const [severity, setSeverity] = useState<string | null>(null);
  const [area, setArea] = useState(defaultArea); const [machine, setMachine] = useState<string>(defaultMachine ?? "");
  const [description, setDescription] = useState(""); const [action, setAction] = useState(""); const [person, setPerson] = useState(""); const [lostTime, setLostTime] = useState(false);
  const [busy, setBusy] = useState(false); const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState<{ id: string; number: string } | null>(null); const [queued, setQueued] = useState(false);
  const needsPerson = kind === "first_aid" || kind === "injury";
  const ready = !!kind && !!severity && area.trim().length >= 2 && description.trim().length >= 10 && (!needsPerson || person.trim().length >= 2);
  async function send() {
    if (!ready || busy) return;
    setBusy(true); setError(null);
    const outcome = await queue.submit({ rpc: "ap_floor", command: "incident_report", label: `Safety report: ${area.trim()}`, payload: {
      request_id: crypto.randomUUID(), kind, severity, area: area.trim(), description: description.trim(), occurred_at: new Date().toISOString(),
      ...(machine ? { machine_id: machine } : {}), ...(action.trim() ? { immediate_action: action.trim() } : {}), ...(needsPerson ? { injured_person: person.trim() } : {}),
      ...(lostTime ? { lost_time: true } : {}), ...(operatorToken ? { operator_token: operatorToken } : {}) } });
    setBusy(false);
    if (outcome.kind === "applied") { const d = outcome.data as { id: string; incident_number: string }; signal("ok"); setSent({ id: d.id, number: d.incident_number }); }
    else if (outcome.kind === "retry") { signal("queued"); setQueued(true); }
    else { signal("fail"); setError(outcome.message); }
  }
  function reset() { setKind(null); setSeverity(null); setDescription(""); setAction(""); setPerson(""); setLostTime(false); setSent(null); setQueued(false); setError(null); }
  if (sent || queued) return <div className="space-y-4">
    <Flash tone={sent ? "ok" : "queued"}>{sent ? t("sf.inc.sent", { number: sent.number }).main : t("sf.inc.queued").main}</Flash>
    {sent ? <><p className="font-bold">{t("sf.inc.addEvidence").main}</p><MediaCapture companyId={companyId} parentKind="safety_incident" parentId={sent.id} t={t} /></> : null}
    <OfflineQueuePanel queue={queue} what="reports" lang={lang} />
    <BigButton tone="light" onClick={reset}><Bi {...t("sf.inc.another")} /></BigButton>
  </div>;
  return <form className="space-y-5" onSubmit={e => { e.preventDefault(); void send(); }}>
    <p className="text-slate-700">{t("sf.inc.help").main}</p>
    <fieldset className="space-y-2"><legend className="text-lg font-black">{t("sf.inc.kind").main}</legend>
      <div className="grid grid-cols-2 gap-3">{INCIDENT_KINDS.map(k => <BigButton key={k} tone={kind === k ? (k === "near_miss" ? "blue" : "red") : "light"} pressed={kind === k} onClick={() => setKind(k)}>
        <Bi {...t(`sf.kind.${k}` as FloorKey)} /></BigButton>)}</div></fieldset>
    <fieldset className="space-y-2"><legend className="text-lg font-black">{t("sf.inc.severity").main}</legend>
      <div className="grid grid-cols-4 gap-2">{SEVERITIES.map(s => <BigButton key={s} tone={severity === s ? (s === "critical" || s === "high" ? "red" : "dark") : "light"} pressed={severity === s} onClick={() => setSeverity(s)}>
        <Bi {...t(`sf.sev.${s}` as FloorKey)} /></BigButton>)}</div></fieldset>
    <label className="block text-lg font-black">{t("sf.inc.area").main}<input className="form-input mt-1 min-h-14 text-lg" value={area} maxLength={80} onChange={e => setArea(e.target.value)} /></label>
    {machines.length ? <label className="block text-lg font-black">{t("sf.inc.machine").main}<select className="form-input mt-1 min-h-14 text-lg" value={machine} onChange={e => setMachine(e.target.value)}>
      <option value="">—</option>{machines.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}</select></label> : null}
    <div><p className="text-lg font-black">{t("sf.inc.description").main}</p><DictationTextarea value={description} onChange={setDescription} maxLength={1000} rows={3} ariaLabel={t("sf.inc.description").main} /></div>
    {needsPerson ? <label className="block text-lg font-black">{t("sf.inc.person").main}<input className="form-input mt-1 min-h-14 text-lg" value={person} maxLength={80} onChange={e => setPerson(e.target.value)} /></label> : null}
    {needsPerson ? <label className="flex min-h-14 items-center gap-3 rounded-2xl border-2 px-4 text-lg font-bold"><input type="checkbox" className="h-6 w-6" checked={lostTime} onChange={e => setLostTime(e.target.checked)} />{t("sf.inc.lostTime").main}</label> : null}
    <div><p className="text-lg font-black">{t("sf.inc.action").main}</p><DictationTextarea value={action} onChange={setAction} maxLength={600} rows={2} ariaLabel={t("sf.inc.action").main} /></div>
    {error ? <Flash tone="fail">{error}</Flash> : null}
    <OfflineQueuePanel queue={queue} what="reports" lang={lang} />
    <BigButton type="submit" tone="red" disabled={!ready || busy}><Bi {...t("sf.inc.submit")} /></BigButton>
  </form>;
}
