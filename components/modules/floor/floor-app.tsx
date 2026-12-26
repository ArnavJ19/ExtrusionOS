"use client";

// FS-33: the /floor experience. The hub lists the stations; each station screen does one task at a time — start the
// station's own capture screen, call for help, do the daily safety check, report an incident — with big buttons, a QR
// scan to choose the press, the operator PIN for shared tablets, the bright-light theme, the language switch with
// "Both" (FS-35) and the offline badge (FS-34). Last good station data is kept on the device for a dropped signal.
import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { AlertTriangle, ClipboardCheck, Download, Factory, Flame, Gauge, KeyRound, LifeBuoy, PackageCheck, Scissors, ShieldCheck, Sun, Thermometer, Truck, Warehouse, QrCode } from "lucide-react";
import { STATIONS, STATION_CHECKLIST, STATION_WORK, SAFETY_SUPERVISORS, parseFloorScan, type Station } from "@/lib/floor/shop-floor";
// Phase 13 §43: shift handover from the station (roles mirror the /production/handover route rule).
const HANDOVER_ROLES: readonly string[] = ["owner", "admin", "production_manager", "production", "factory_manager", "quality", "dispatch_manager"];
import { floorPair, type FloorKey, type FloorLanguage } from "@/lib/i18n/floor";
import { FloorLanguageToggle } from "@/components/modules/autopilot-batch9/floor-language";
import { useOfflineQueue } from "@/components/modules/offline/offline-queue";
import { OfflineQueuePanel } from "@/components/modules/offline/offline-core";
import { Bi, BigButton, Flash, FloorFrame, QrScanDialog, cacheRead, floorCall, signal, useHighContrast, usePwa } from "./floor-kit";
import { OperatorBar, OperatorDialog, useFloorOperator } from "./operator";
import { HelpButtons } from "./help-call";
import { ChecklistList, ChecklistRun, useChecklists, type TodayCheck } from "./checklist";
import { IncidentReport } from "./incident-report";
import { ShiftJobs, StationWork } from "./shift-jobs";
import { visibleInterval } from "@/lib/hooks/visible-interval";

const ICONS: Record<Station, typeof Factory> = { press: Gauge, saw: Scissors, ageing: Thermometer, qc_bench: ShieldCheck, packing: PackageCheck, gate: Truck, furnace: Flame, stores: Warehouse };
type StationData = { machines: { id: string; name: string; type: string | null }[]; open_calls: number; business_date: string };
type Wall = { days_since_incident: number | null };

export function FloorApp({ companyId, userId, userName, role, lang, bilingual, station = null }: {
  companyId: string; userId: string; userName: string; role: string; lang: FloorLanguage; bilingual: boolean; station?: Station | null;
}) {
  const t = useMemo(() => floorPair(lang, bilingual), [lang, bilingual]);
  const [contrast, setContrast] = useHighContrast();
  const install = usePwa();
  const op = useFloorOperator(companyId, userId);
  const [switching, setSwitching] = useState(false);
  const cacheKey = `${companyId}:${userId}`;
  const [data, setData] = useState<StationData | null>(null);
  const [wall, setWall] = useState<Wall | null>(null);
  const load = useCallback(async () => {
    const [s, w] = await Promise.all([floorCall<StationData>("stations"), floorCall<Wall>("wall")]);
    if (s.success) setData(cacheRead(`${cacheKey}:stations`, s.data));
    if (w.success) setWall(w.data);
  }, [cacheKey]);
  // Entries sent later from the phone queue change the open-call count, so the station data is read again.
  const queue = useOfflineQueue(companyId, userId, () => { void load(); });
  useEffect(() => { setData(d => d ?? cacheRead<StationData>(`${cacheKey}:stations`)); void load(); const stop = visibleInterval(() => { void load(); }, 60000); return stop; }, [load, cacheKey]);

  return <FloorFrame highContrast={contrast}>
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex flex-wrap gap-2">
        <button type="button" aria-pressed={contrast} onClick={() => setContrast(!contrast)} className="floor-btn inline-flex min-h-12 items-center gap-2 rounded-xl border-2 border-slate-300 bg-white px-3 font-bold"><Sun className="h-5 w-5" aria-hidden="true" />{t("sf.highContrast").main}</button>
        {install ? <button type="button" onClick={() => void install()} className="floor-btn inline-flex min-h-12 items-center gap-2 rounded-xl border-2 border-slate-300 bg-white px-3 font-bold"><Download className="h-5 w-5" aria-hidden="true" />{t("sf.install").main}</button> : null}
      </div>
      <FloorLanguageToggle lang={lang} bilingual={bilingual} />
    </div>
    <OperatorBar t={t} signedInName={userName} operator={op.operator} onSwitch={() => setSwitching(true)} onEnd={() => void op.end()} />
    <div className="flex flex-wrap gap-2 text-sm font-black">
      {!queue.online ? <span className="rounded-full bg-amber-500 px-3 py-1 text-slate-950">{t("sf.offline").main}</span> : null}
      {queue.pending.length ? <span className="rounded-full bg-amber-100 px-3 py-1 text-amber-950">{t("sf.waiting", { n: queue.pending.length }).main}</span> : null}
      {data ? <Link href="/floor/help" className={`rounded-full px-3 py-1 ${data.open_calls ? "bg-amber-500 text-slate-950" : "bg-slate-100 text-slate-800"}`}>{t("sf.openCalls", { n: data.open_calls }).main}</Link> : null}
      {wall ? <span className="rounded-full bg-emerald-100 px-3 py-1 text-emerald-950">{wall.days_since_incident === null ? t("sf.noIncidentYet").main : t("sf.daysSafe", { n: wall.days_since_incident }).main}</span> : null}
    </div>
    <OfflineQueuePanel queue={queue} what="floor entries" lang={lang} />
    {station ? <StationScreen key={station} station={station} t={t} lang={lang} bilingual={bilingual} role={role} companyId={companyId} userId={userId} machines={data?.machines ?? []}
      operatorToken={op.token} queue={queue} cacheKey={cacheKey} onCalled={() => void load()} /> : <Hub t={t} canReview={SAFETY_SUPERVISORS.some(supervisor => supervisor === role)} />}
    {switching ? <OperatorDialog t={t} onClose={() => setSwitching(false)} onDone={o => { op.setOperator(o); setSwitching(false); }} /> : null}
  </FloorFrame>;
}

function Hub({ t, canReview }: { t: ReturnType<typeof floorPair>; canReview: boolean }) {
  return <>
    <div><h1 className="text-3xl font-black"><Bi start {...t("sf.title")} /></h1><p className="mt-1 text-slate-700">{t("sf.subtitle").main}</p></div>
    <div className="grid grid-cols-2 gap-3">{STATIONS.map(s => { const Icon = ICONS[s];
      return <Link key={s} href={`/floor/${s}`} className="floor-btn flex min-h-32 flex-col items-center justify-center gap-2 rounded-3xl bg-slate-950 p-4 text-center text-white shadow-sm active:scale-[0.98]">
        <Icon className="h-9 w-9 text-amber-400" aria-hidden="true" /><span className="text-xl font-black"><Bi {...t(`sf.station.${s}` as FloorKey)} /></span>
        <span className="text-sm font-semibold text-slate-300">{t(`sf.stationHelp.${s}` as FloorKey).main}</span></Link>; })}</div>
    <div className="grid gap-3 sm:grid-cols-3">
      <Link href="/floor/help" className="floor-btn flex min-h-16 items-center justify-center gap-2 rounded-2xl border-2 border-amber-500 bg-amber-50 px-4 text-lg font-black"><LifeBuoy className="h-6 w-6" aria-hidden="true" /><Bi {...t("sf.board")} /></Link>
      <Link href="/safety/new" className="floor-btn flex min-h-16 items-center justify-center gap-2 rounded-2xl border-2 border-rose-500 bg-rose-50 px-4 text-lg font-black"><AlertTriangle className="h-6 w-6" aria-hidden="true" /><Bi {...t("sf.reportIncident")} /></Link>
      <Link href="/floor/pin" className="floor-btn flex min-h-16 items-center justify-center gap-2 rounded-2xl border-2 border-slate-300 bg-white px-4 text-lg font-black"><KeyRound className="h-6 w-6" aria-hidden="true" /><Bi {...t("sf.myPin")} /></Link>
    </div>
    {canReview ? <Link href="/floor/adoption" className="inline-flex min-h-11 items-center rounded-xl border border-slate-300 bg-white px-3 font-bold"><Bi {...t("sf.entryTiming")} /></Link> : null}
  </>;
}

function StationScreen({ station, t, lang, bilingual, role, companyId, userId, machines, operatorToken, queue, cacheKey, onCalled }: {
  station: Station; t: ReturnType<typeof floorPair>; lang: FloorLanguage; bilingual: boolean; role: string; companyId: string; userId: string;
  machines: StationData["machines"]; operatorToken?: string; queue: ReturnType<typeof useOfflineQueue>; cacheKey: string; onCalled: () => void;
}) {
  const presses = machines.filter(m => m.type === "extrusion_press");
  const [machine, setMachine] = useState<string>("");
  useEffect(() => { try { setMachine(localStorage.getItem(`eos-floor-press:${cacheKey}`) ?? ""); } catch { /* optional */ } }, [cacheKey]);
  const [scanning, setScanning] = useState(false); const [scanError, setScanError] = useState<string | null>(null);
  const [view, setView] = useState<"home" | "incident" | "check">("home"); const [check, setCheck] = useState<TodayCheck | null>(null);
  const checks = useChecklists(cacheKey);
  const choose = (id: string) => { setMachine(id); try { localStorage.setItem(`eos-floor-press:${cacheKey}`, id); } catch { /* optional */ } };
  const onScan = useCallback((text: string) => {
    setScanning(false);
    const s = parseFloorScan(text);
    if (s.kind === "machine" && machines.some(m => m.id === s.id)) { signal("ok"); setScanError(null); choose(s.id); }
    else { signal("fail"); setScanError(t("sf.scanUnknown").main); }
  }, [machines, t]);
  const work = STATION_WORK[station];
  const canWork = !!work && work.roles.includes(role);
  const usesPress = station === "press";
  const machineId = usesPress && presses.some(p => p.id === machine) ? machine : null;
  const area = STATION_CHECKLIST[station];
  const myChecks = (checks.today ?? []).filter(c => c.area_kind === area && (area !== "press" || !machineId || c.machine_id === machineId));
  const template = check ? checks.templates.find(x => x.id === check.template_id) : null;
  const pressName = presses.find(p => p.id === machineId)?.name ?? null;

  if (view === "incident") return <section className="space-y-4"><h1 className="text-2xl font-black"><Bi start {...t("sf.inc.title")} /></h1>
    <IncidentReport t={t} lang={lang} companyId={companyId} userId={userId} machines={machines.map(m => ({ id: m.id, name: m.name }))} defaultArea={pressName ?? t(`sf.station.${station}` as FloorKey).main}
      defaultMachine={machineId} operatorToken={operatorToken} />
    <BigButton tone="light" onClick={() => setView("home")}><Bi {...t("sf.back")} /></BigButton></section>;
  if (view === "check" && check && template) return <ChecklistRun t={t} lang={lang} bilingual={bilingual} companyId={companyId} userId={userId} check={check} template={template} operatorToken={operatorToken}
    onDone={() => void checks.reload()} onBack={() => { setView("home"); setCheck(null); void checks.reload(); }} />;

  const Icon = ICONS[station];
  return <>
    <div className="flex items-center gap-3"><Link href="/floor" className="floor-btn inline-flex min-h-12 items-center rounded-xl border-2 border-slate-300 bg-white px-3 font-black">← {t("sf.back").main}</Link>
      <h1 className="flex items-center gap-2 text-3xl font-black"><Icon className="h-8 w-8 text-amber-500" aria-hidden="true" /><Bi {...t(`sf.station.${station}` as FloorKey)} /></h1></div>
    <Link href={`/floor/${station}/guide`} className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-slate-300 bg-white px-3 font-bold">
      <ClipboardCheck className="h-5 w-5" aria-hidden="true" /><Bi start {...t("sf.stationGuide")} />
    </Link>
    {HANDOVER_ROLES.includes(role) ? <Link href="/production/handover" className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-slate-300 bg-white px-3 font-bold">
      <ClipboardCheck className="h-5 w-5" aria-hidden="true" /><Bi start {...t("sf.handover")} />
    </Link> : null}
    {usesPress ? <section className="space-y-2 rounded-2xl border-2 border-slate-200 bg-white p-3">
      <p className="text-lg font-black">{pressName ? t("sf.pressChosen", { name: pressName }).main : t("sf.anyPress").main}</p>
      <div className="grid grid-cols-2 gap-3">
        <BigButton tone="blue" onClick={() => setScanning(true)} className="gap-2"><QrCode className="h-6 w-6" aria-hidden="true" /><Bi {...t("sf.scanPress")} /></BigButton>
        <select aria-label={t("sf.choosePress").main} className="form-input min-h-16 text-lg font-bold" value={machineId ?? ""} onChange={e => choose(e.target.value)}>
          <option value="">{t("sf.choosePress").main}</option>{presses.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
      </div>
      {scanError ? <Flash tone="fail">{scanError}</Flash> : null}
    </section> : null}
    {canWork ? <Link href={work!.href} className="floor-btn flex min-h-20 items-center justify-center gap-3 rounded-2xl bg-emerald-600 px-4 text-2xl font-black text-white"><Factory className="h-7 w-7" aria-hidden="true" /><Bi {...t("sf.startWork")} /></Link>
      : <p className="rounded-2xl border bg-slate-50 p-3 text-sm text-slate-600">{t("sf.noWork").main}</p>}
    {usesPress && canWork ? <ShiftJobs companyId={companyId} userId={userId} machineId={machineId} online={queue.online} t={t} /> : null}
    {station !== "press" && canWork ? <StationWork station={station} companyId={companyId} userId={userId} online={queue.online} t={t} /> : null}
    <HelpButtons t={t} station={station} machineId={machineId} operatorToken={operatorToken} queue={queue} disabled={usesPress && !machineId && presses.length > 0} onCalled={onCalled} />
    <section className="space-y-3"><h2 className="flex items-center gap-2 text-xl font-black"><ClipboardCheck className="h-6 w-6" aria-hidden="true" /><Bi start {...t("sf.dailyCheck")} /></h2>
      {checks.error && !checks.today ? <Flash tone="fail">{checks.error}</Flash> : null}
      <ChecklistList t={t} lang={lang} bilingual={bilingual} checks={myChecks} onOpen={c => { setCheck(c); setView("check"); }} /></section>
    <BigButton tone="red" onClick={() => setView("incident")} className="gap-2"><AlertTriangle className="h-6 w-6" aria-hidden="true" /><Bi {...t("sf.reportIncident")} /></BigButton>
    {scanning ? <QrScanDialog title={t("sf.scanTitle").main} blocked={t("sf.cameraBlocked").main} onScan={onScan} onClose={() => setScanning(false)} /> : null}
  </>;
}
