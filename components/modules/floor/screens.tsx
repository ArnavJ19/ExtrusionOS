"use client";

// Client wrappers for the floor-facing pages outside a station: the live help board, the incident report reached from
// any phone (/safety/new), and today's safety checks (/safety/checklists). Each picks up the PIN-verified operator of
// this tab, so a shared tablet keeps naming the right person.
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { floorPair, type FloorLanguage } from "@/lib/i18n/floor";
import { HelpBoard } from "./help-call";
import { IncidentReport } from "./incident-report";
import { ChecklistList, ChecklistRun, useChecklists, type TodayCheck } from "./checklist";
import { Bi, FloorFrame, floorCall, useHighContrast } from "./floor-kit";
import { OperatorBar, OperatorDialog, useFloorOperator } from "./operator";
import { FloorLanguageToggle } from "@/components/modules/autopilot-batch9/floor-language";

type Common = { companyId: string; userId: string; userName: string; lang: FloorLanguage; bilingual: boolean };

function Chrome({ companyId, userId, userName, lang, bilingual, children }: Common & { children: (token: string | undefined) => ReactNode }) {
  const t = useMemo(() => floorPair(lang, bilingual), [lang, bilingual]);
  const [contrast] = useHighContrast();
  const op = useFloorOperator(companyId, userId);
  const [switching, setSwitching] = useState(false);
  return <FloorFrame highContrast={contrast}>
    <div className="flex justify-end"><FloorLanguageToggle lang={lang} bilingual={bilingual} /></div>
    <OperatorBar t={t} signedInName={userName} operator={op.operator} onSwitch={() => setSwitching(true)} onEnd={() => void op.end()} />
    {children(op.token)}
    {switching ? <OperatorDialog t={t} onClose={() => setSwitching(false)} onDone={o => { op.setOperator(o); setSwitching(false); }} /> : null}
  </FloorFrame>;
}

export function HelpBoardScreen(props: Common) {
  const t = useMemo(() => floorPair(props.lang, props.bilingual), [props.lang, props.bilingual]);
  return <Chrome {...props}>{token => <>
    <div><h1 className="text-3xl font-black"><Bi start {...t("sf.board")} /></h1><p className="mt-1 text-slate-700">{t("sf.boardHelp").main}</p></div>
    <HelpBoard t={t} operatorToken={token} />
  </>}</Chrome>;
}

export function IncidentNewScreen(props: Common) {
  const t = useMemo(() => floorPair(props.lang, props.bilingual), [props.lang, props.bilingual]);
  const [machines, setMachines] = useState<{ id: string; name: string }[]>([]);
  useEffect(() => { void floorCall<{ machines: { id: string; name: string }[] }>("stations").then(r => { if (r.success) setMachines(r.data.machines); }); }, []);
  return <Chrome {...props}>{token => <>
    <h1 className="text-3xl font-black"><Bi start {...t("sf.inc.title")} /></h1>
    <IncidentReport t={t} lang={props.lang} companyId={props.companyId} userId={props.userId} machines={machines} operatorToken={token} />
  </>}</Chrome>;
}

export function ChecklistScreen(props: Common) {
  const t = useMemo(() => floorPair(props.lang, props.bilingual), [props.lang, props.bilingual]);
  const checks = useChecklists(`${props.companyId}:${props.userId}`);
  const [open, setOpen] = useState<TodayCheck | null>(null);
  const template = open ? checks.templates.find(x => x.id === open.template_id) : null;
  return <Chrome {...props}>{token => open && template
    ? <ChecklistRun t={t} lang={props.lang} bilingual={props.bilingual} companyId={props.companyId} userId={props.userId} check={open} template={template} operatorToken={token}
      onDone={() => void checks.reload()} onBack={() => { setOpen(null); void checks.reload(); }} />
    : <>
      <div><h1 className="text-3xl font-black"><Bi start {...t("sf.chk.title")} /></h1><p className="mt-1 text-slate-700">{t("sf.chk.help").main}</p></div>
      {checks.error && !checks.today ? <p role="alert" className="text-rose-700">{checks.error}</p> : null}
      {checks.today ? <ChecklistList t={t} lang={props.lang} bilingual={props.bilingual} checks={checks.today} onOpen={setOpen} /> : <p role="status">…</p>}
    </>}</Chrome>;
}
