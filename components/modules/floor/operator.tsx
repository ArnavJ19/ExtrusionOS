"use client";

// FS-33: a shared floor tablet stays signed in once; each operator steps up with their PIN or badge instead of logging
// the tablet out. The database gives a 15-minute operator token (renewed by each entry) that only this signed-in
// session can use; floor entries then carry the operator as well as the signed-in account.
import { useCallback, useEffect, useState } from "react";
import { roundHalfUp } from "@/lib/calculations/pcda/rounding";
import { parseFloorScan } from "@/lib/floor/shop-floor";
import type { FloorPair } from "@/lib/i18n/floor";
import { Bi, BigButton, Flash, NumberPad, QrScanDialog, floorCall, signal } from "./floor-kit";

export type FloorOperator = { token: string; operator_id: string; name: string; expires_at: string };
const key = (companyId: string, userId: string) => `eos-floor-operator:${companyId}:${userId}`;

export function useFloorOperator(companyId: string, userId: string) {
  const [operator, setOperator] = useState<FloorOperator | null>(null);
  const store = useCallback((next: FloorOperator | null) => {
    setOperator(next);
    try { if (next) sessionStorage.setItem(key(companyId, userId), JSON.stringify(next)); else sessionStorage.removeItem(key(companyId, userId)); } catch { /* this tab only */ }
  }, [companyId, userId]);
  useEffect(() => {
    let saved: FloorOperator | null = null;
    try { const raw = sessionStorage.getItem(key(companyId, userId)); saved = raw ? JSON.parse(raw) as FloorOperator : null; } catch { saved = null; }
    if (!saved || new Date(saved.expires_at).getTime() <= Date.now()) { store(null); return; }
    setOperator(saved);
  }, [companyId, userId, store]);
  // Re-read the token's expiry (each entry extends it) and drop it once it has lapsed.
  useEffect(() => {
    if (!operator) return;
    const check = async () => {
      const r = await floorCall<{ active: boolean; expires_at?: string; name?: string; operator_id?: string }>("operator_status", { operator_token: operator.token });
      if (r.success && !r.data.active) store(null);
      else if (r.success && r.data.expires_at && r.data.expires_at !== operator.expires_at) store({ ...operator, expires_at: r.data.expires_at });
    };
    const timer = setInterval(() => { void check(); }, 60000);
    return () => clearInterval(timer);
  }, [operator, store]);
  const end = useCallback(async () => { if (operator) await floorCall("operator_end", { operator_token: operator.token }); store(null); }, [operator, store]);
  return { operator, token: operator?.token, setOperator: store, end };
}

export function OperatorBar({ t, signedInName, operator, onSwitch, onEnd }: { t: FloorPair; signedInName: string; operator: FloorOperator | null; onSwitch: () => void; onEnd: () => void }) {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => { setNow(Date.now()); const timer = setInterval(() => setNow(Date.now()), 30000); return () => clearInterval(timer); }, []);
  const left = operator && now !== null ? Math.max(0, roundHalfUp((new Date(operator.expires_at).getTime() - now) / 60000)) : 0;
  return <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-slate-900 p-3 text-white">
    <div className="min-w-0">
      <p className="truncate text-lg font-black">{operator ? t("sf.operatorActive", { name: operator.name }).main : t("sf.operatorSignedIn", { name: signedInName }).main}</p>
      {operator ? <p className="text-sm text-slate-300">{t("sf.operatorLeft", { m: left }).main}</p> : null}
    </div>
    <div className="flex gap-2">
      {operator ? <button type="button" onClick={onEnd} className="floor-btn min-h-12 rounded-xl border border-white/40 px-3 font-bold">{t("sf.endOperator").main}</button> : null}
      <button type="button" onClick={onSwitch} className="floor-btn min-h-12 rounded-xl bg-amber-400 px-4 font-black text-slate-950"><Bi {...t("sf.switch")} /></button>
    </div>
  </div>;
}

type Person = { user_id: string; name: string; role: string; has_pin: boolean; has_badge: boolean };

export function OperatorDialog({ t, onDone, onClose }: { t: FloorPair; onDone: (op: FloorOperator) => void; onClose: () => void }) {
  const [people, setPeople] = useState<Person[]>([]); const [search, setSearch] = useState("");
  const [person, setPerson] = useState<Person | null>(null); const [badge, setBadge] = useState<string | null>(null);
  const [pin, setPin] = useState(""); const [message, setMessage] = useState<{ tone: "fail" | "info"; text: string } | null>(null);
  const [scanning, setScanning] = useState(false); const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    void floorCall<{ rows: Person[] }>("operators", { search: search || undefined }).then(r => { if (live && r.success) setPeople(r.data.rows); });
    return () => { live = false; };
  }, [search]);
  async function verify(payload: Record<string, unknown>) {
    setBusy(true); setMessage(null);
    const r = await floorCall<{ verified: boolean; token?: string; operator_id?: string; name?: string; expires_at?: string; attempts_left?: number; locked_until?: string; message?: string }>("operator_verify", payload);
    setBusy(false); setPin("");
    if (!r.success) { signal("fail"); setMessage({ tone: "fail", text: r.error }); return; }
    if (!r.data.verified) {
      signal("fail");
      if (r.data.locked_until) setMessage({ tone: "fail", text: t("sf.pinLocked").main });
      else if (typeof r.data.attempts_left === "number") setMessage({ tone: "fail", text: t("sf.wrongPin", { n: r.data.attempts_left }).main });
      else setMessage({ tone: "info", text: t("sf.enterPin").main });
      return;
    }
    signal("ok");
    onDone({ token: r.data.token!, operator_id: r.data.operator_id!, name: r.data.name!, expires_at: r.data.expires_at! });
  }
  const scanned = useCallback((text: string) => {
    setScanning(false);
    const s = parseFloorScan(text);
    if (s.kind !== "badge") { signal("fail"); setMessage({ tone: "fail", text: t("sf.scanUnknown").main }); return; }
    setBadge(s.code); setPerson(null);
    void verify({ badge_code: s.code });
  }, [t]);
  const choosing = !person && !badge;
  return <div role="dialog" aria-modal="true" aria-label={t("sf.pinTitle").main} className="fixed inset-0 z-40 flex items-end justify-center bg-black/60 p-3 sm:items-center">
    <div className="max-h-[92vh] w-full max-w-md space-y-4 overflow-y-auto rounded-3xl bg-white p-4">
      <div className="flex items-center justify-between"><p className="text-xl font-black">{t("sf.pinTitle").main}</p><button type="button" onClick={onClose} className="min-h-12 min-w-12 rounded-xl border text-xl font-black" aria-label={t("sf.cancel").main}>✕</button></div>
      {message ? <Flash tone={message.tone}>{message.text}</Flash> : null}
      {choosing ? <>
        <BigButton tone="blue" onClick={() => setScanning(true)}><Bi {...t("sf.scanBadge")} /></BigButton>
        <label className="block text-sm font-bold">{t("sf.findPerson").main}<input className="form-input mt-1 min-h-12 text-lg" value={search} maxLength={80} onChange={e => setSearch(e.target.value)} /></label>
        <div className="grid gap-2">{people.map(p => <button key={p.user_id} type="button" disabled={!p.has_pin} onClick={() => { setPerson(p); setPin(""); setMessage(null); }}
          className="floor-btn flex min-h-14 items-center justify-between rounded-2xl border-2 border-slate-200 px-4 text-left text-lg font-bold disabled:opacity-50">
          <span>{p.name}</span><span className="text-sm font-semibold text-slate-500">{p.has_pin ? "" : t("sf.noPin").main}</span></button>)}</div>
        <p className="text-sm text-slate-600">{t("sf.setPinHint").main}</p>
      </> : <>
        <p className="text-lg font-bold">{person?.name ?? badge}</p>
        <NumberPad value={pin} onChange={setPin} masked label={t("sf.enterPin").main} />
        <div className="grid grid-cols-2 gap-3">
          <BigButton tone="light" onClick={() => { setPerson(null); setBadge(null); setPin(""); setMessage(null); }}>{t("sf.back").main}</BigButton>
          <BigButton tone="green" disabled={busy || pin.length < 4} onClick={() => void verify(person ? { user_id: person.user_id, pin } : { badge_code: badge, pin })}><Bi {...t("sf.done")} /></BigButton>
        </div>
      </>}
      {scanning ? <QrScanDialog title={t("sf.scanTitle").main} blocked={t("sf.cameraBlocked").main} onScan={scanned} onClose={() => setScanning(false)} /> : null}
    </div>
  </div>;
}
