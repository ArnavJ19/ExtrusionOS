"use client";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { when } from "@/lib/trade/model";
import { deviceName, phoneOff, phoneOn, phoneState, type PhoneState } from "@/lib/trade/phone-alerts";
import { Message, box, note, useCommand, useTradeContext } from "./kit";

type Row = { id: string; browser: string | null; since: string; last: string | null };
export function PhoneAlerts({ publicKey, rows }: { publicKey: string | null; rows: Row[] }) {
  const { t, lang } = useTradeContext(), { run, busy, message } = useCommand(), [state, setState] = useState<PhoneState | "asking">("asking"), [error, setError] = useState("");
  useEffect(() => { void phoneState().then(setState); }, []);
  const on = async () => {
    setError(""); try { const r = await phoneOn(publicKey!); if (typeof r === "string") { setState(r); return; } run("push.on", { ...r, lang }, () => setState("on")); } catch { setError("The alerts could not be switched on in this browser."); }
  };
  const off = async () => { setError(""); try { const endpoint = await phoneOff(); setState("off"); if (endpoint) run("push.off", { endpoint }); } catch { setError("The alerts could not be switched off. Try again."); } };
  return <div className="max-w-2xl space-y-4"><section className={`${box} space-y-3`}>
    {!publicKey ? <p className={note}>{t("Phone alerts are not set up on this server yet. Omalco adds the push keys first.")}</p>
      : state === "unsupported" ? <p className={note}>{t("This browser cannot receive alerts. On an iPhone, first add this app to the home screen and open it from there.")}</p>
      : state === "denied" ? <p className={note}>{t("Alerts are blocked for this app in the phone's settings. Allow notifications there, then come back.")}</p>
      : <><p className="text-lg font-bold" role="status">{t(state === "on" ? "Alerts are on for this phone." : state === "off" ? "Alerts are off for this phone." : "Checking this phone…")}</p>
        <Button type="button" variant={state === "on" ? "secondary" : undefined} className="min-h-12" disabled={busy || state === "asking"} onClick={() => void (state === "on" ? off() : on())}>{t(state === "on" ? "Turn the alerts off" : "Turn the alerts on")}</Button></>}
    <Message value={message ?? (error ? { ok: false, text: error } : null)} />
    <ul className="list-disc space-y-1 pl-5 text-sm"><li>{t("You get only the alerts and tasks that are meant for you.")}</li><li>{t("The locked screen shows the kind of work and the site, never a customer or an amount.")}</li><li>{t("From 9 at night to 7 in the morning only critical alerts ring; the others come at 7.")}</li><li>{t("Signing out ends the alerts on this phone.")}</li></ul></section>
    {rows.length ? <section className={box}><h2 className="mb-2 font-bold">{t("Your phones with alerts")}</h2><ul className="divide-y">{rows.map(r => <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm"><span><b>{deviceName(r.browser)}</b><span className="block text-slate-700">{t("On since {a}", { a: when(r.since) })}{r.last ? ` · ${t("last alert {a}", { a: when(r.last) })}` : ""}</span></span><Button type="button" variant="secondary" className="min-h-11" disabled={busy} onClick={() => run("push.off", { id: r.id })}>{t("Turn off")}</Button></li>)}</ul></section> : null}</div>;
}
