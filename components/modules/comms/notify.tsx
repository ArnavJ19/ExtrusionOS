"use client";

// FS-86 / FS-127 screens: a person's channels per urgency level (role-required channels locked on), quiet hours,
// digest hour, email and WhatsApp opt-in, push on this device; the owner's monthly review (open rate per type,
// digest-only or off, role rules, escalation minutes); the delivery outbox; and "I'm on it" for act-now alerts.
import { useEffect, useState } from "react";
import Link from "next/link";
import { BellRing } from "lucide-react";
import { CHANNELS, LEVEL_CHANNELS, URGENCY, URGENCY_HELP, indianDateTime, type Channel, type Urgency } from "@/lib/comms/commands";
import { useLiveTables } from "@/lib/realtime/live";
import { Empty, Loading, Notice, Pager, StateBadge, UrgencyBadge, btn, btnDark, commsCall, input, useRead } from "./kit";

type Prefs = { act_now: Channel[]; today: Channel[]; fyi: Channel[]; quiet_start: number | null; quiet_end: number | null; daily_hour: number; email_enabled: boolean; whatsapp_opt_in: boolean;
  whatsapp_phone: string | null; email: string | null; role: string; required: Partial<Record<Urgency, { channels: Channel[]; bypass_quiet_hours: boolean }>>; push_devices: number;
  recent: { channel: Channel; state: string; reason: string | null; title: string; at: string; sent_at: string | null }[] };

const HOURS = Array.from({ length: 24 }, (_, h) => h);
const hourLabel = (h: number) => `${String(h).padStart(2, "0")}:00`;

function b64url(buffer: ArrayBuffer | null) {
  if (!buffer) return "";
  return btoa(String.fromCharCode(...new Uint8Array(buffer))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function keyBytes(base64url: string) {
  const raw = atob(base64url.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (base64url.length % 4)) % 4));
  return Uint8Array.from(raw, c => c.charCodeAt(0));
}

function PushOnThisDevice({ publicKey, onChange }: { publicKey: string | null; onChange: () => void }) {
  const [state, setState] = useState<"unknown" | "unsupported" | "on" | "off" | "denied">("unknown");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (typeof window === "undefined" || !("serviceWorker" in navigator) || !("PushManager" in window)) { setState("unsupported"); return; }
    if (Notification.permission === "denied") { setState("denied"); return; }
    navigator.serviceWorker.getRegistration("/").then(reg => reg?.pushManager.getSubscription()).then(sub => setState(sub ? "on" : "off")).catch(() => setState("off"));
  }, []);
  if (!publicKey) return <Notice tone="warn">Push alerts are not set up on this server yet (the owner adds VAPID keys). Until then act-now alerts go by the other channels you choose.</Notice>;
  if (state === "unsupported") return <Notice tone="info">This browser cannot receive push alerts. On a phone, add ExtrusionOS to the home screen first, or choose WhatsApp or email.</Notice>;
  if (state === "denied") return <Notice tone="warn">Notifications are blocked for this site in the browser settings. Allow them there, then come back.</Notice>;
  async function enable() {
    setBusy(true); setError(null);
    try {
      const permission = await Notification.requestPermission();
      if (permission !== "granted") { setState(permission === "denied" ? "denied" : "off"); setBusy(false); return; }
      const reg = await navigator.serviceWorker.register("/sw.js", { scope: "/" });
      await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey!) });
      const r = await commsCall("push_subscribe", { endpoint: sub.endpoint, p256dh: b64url(sub.getKey("p256dh")), auth: b64url(sub.getKey("auth")), user_agent: navigator.userAgent.slice(0, 300) });
      if (!r.success) { await sub.unsubscribe(); setError(r.error); } else { setState("on"); onChange(); }
    } catch { setError("Push could not be switched on in this browser."); }
    setBusy(false);
  }
  async function disable() {
    setBusy(true);
    const reg = await navigator.serviceWorker.getRegistration("/"); const sub = await reg?.pushManager.getSubscription();
    if (sub) { await commsCall("push_unsubscribe", { endpoint: sub.endpoint }); await sub.unsubscribe(); }
    setState("off"); setBusy(false); onChange();
  }
  return <div className="space-y-2">
    {state === "on" ? <p className="text-sm font-semibold text-emerald-800">Push alerts are on for this device.</p> : <p className="text-sm">Push alerts are off for this device.</p>}
    <button type="button" className={state === "on" ? btn : btnDark} disabled={busy || state === "unknown"} onClick={state === "on" ? disable : enable}><BellRing className="h-4 w-4" aria-hidden="true" />{state === "on" ? "Turn off push on this device" : "Enable push on this device"}</button>
    {error ? <Notice tone="fail">{error}</Notice> : null}
  </div>;
}

export function PreferencesClient({ pushPublicKey }: { pushPublicKey: string | null }) {
  const r = useRead<Prefs>("prefs_get", {});
  useLiveTables("prefs-deliveries", ["notification_deliveries"], () => { void r.reload(); });
  const [form, setForm] = useState<Prefs | null>(null);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ tone: "ok" | "fail"; text: string } | null>(null);
  useEffect(() => { if (r.data) setForm(f => f ?? r.data); }, [r.data]);
  const p = form;
  function toggle(level: Urgency, channel: Channel) {
    if (!p) return;
    const list = p[level];
    setForm({ ...p, [level]: list.includes(channel) ? list.filter(c => c !== channel) : [...list, channel] });
  }
  async function save() {
    if (!p) return;
    setSaving(true); setMessage(null);
    const res = await commsCall<Prefs>("prefs_save", { act_now: p.act_now, today: p.today, fyi: p.fyi, quiet_start: p.quiet_start, quiet_end: p.quiet_end, daily_hour: p.daily_hour,
      email_enabled: p.email_enabled, whatsapp_opt_in: p.whatsapp_opt_in, whatsapp_phone: p.whatsapp_phone?.trim() ? p.whatsapp_phone.trim() : null });
    setSaving(false);
    if (res.success) { setForm(res.data); setMessage({ tone: "ok", text: "Saved. New alerts follow these settings." }); } else setMessage({ tone: "fail", text: res.error });
  }
  return <div className="space-y-5">
    {r.error ? <Notice tone="fail">{r.error}</Notice> : null}
    {r.loading && !p ? <Loading /> : null}
    {p ? <>
      <section className="space-y-4 rounded-3xl border bg-white p-4">
        <h2 className="font-black">How each level reaches you</h2>
        {(Object.keys(URGENCY) as Urgency[]).map(level => {
          const required = p.required[level]?.channels ?? [];
          return <fieldset key={level} className="space-y-2 rounded-2xl border p-3">
            <legend className="px-1 font-black"><UrgencyBadge urgency={level} /> {URGENCY[level]}</legend>
            <p className="text-sm text-slate-600">{URGENCY_HELP[level]} Always shown in the app.</p>
            <div className="flex flex-wrap gap-2">{LEVEL_CHANNELS[level].map(channel => {
              const locked = required.includes(channel);
              const on = locked || p[level].includes(channel);
              return <label key={channel} className={`inline-flex min-h-11 items-center gap-2 rounded-xl border px-3 text-sm font-bold ${on ? "border-slate-900 bg-slate-900 text-white" : ""} ${locked ? "opacity-90" : ""}`}>
                <input type="checkbox" className="h-4 w-4" checked={on} disabled={locked} onChange={() => toggle(level, channel)} />{CHANNELS[channel]}{locked ? " (required for your role)" : ""}</label>;
            })}</div>
            {p.required[level]?.bypass_quiet_hours ? <p className="text-xs font-semibold text-rose-800">Your role receives these even during quiet hours.</p> : null}
          </fieldset>;
        })}
      </section>
      <section className="grid gap-4 rounded-3xl border bg-white p-4 md:grid-cols-2">
        <div className="space-y-2"><h2 className="font-black">Quiet hours</h2><p className="text-sm text-slate-600">Push, email and WhatsApp wait until quiet hours end (India time). Act-now alerts wait too unless your role requires them.</p>
          <div className="flex flex-wrap items-end gap-2">
            <label className="text-sm font-bold">From<select className={input} value={p.quiet_start ?? ""} onChange={e => setForm({ ...p, quiet_start: e.target.value === "" ? null : Number(e.target.value), quiet_end: e.target.value === "" ? null : p.quiet_end ?? 7 })}><option value="">No quiet hours</option>{HOURS.map(h => <option key={h} value={h}>{hourLabel(h)}</option>)}</select></label>
            {p.quiet_start !== null ? <label className="text-sm font-bold">Until<select className={input} value={p.quiet_end ?? ""} onChange={e => setForm({ ...p, quiet_end: Number(e.target.value) })}>{HOURS.map(h => <option key={h} value={h}>{hourLabel(h)}</option>)}</select></label> : null}
          </div></div>
        <div className="space-y-2"><h2 className="font-black">Daily digest</h2><p className="text-sm text-slate-600">FYI items are collected and arrive together once a day.</p>
          <label className="text-sm font-bold">Send my digest at<select className={input} value={p.daily_hour} onChange={e => setForm({ ...p, daily_hour: Number(e.target.value) })}>{HOURS.map(h => <option key={h} value={h}>{hourLabel(h)}</option>)}</select></label></div>
        <div className="space-y-2"><h2 className="font-black">Email</h2>
          <label className="inline-flex min-h-11 items-center gap-2 text-sm font-bold"><input type="checkbox" className="h-4 w-4" checked={p.email_enabled} onChange={e => setForm({ ...p, email_enabled: e.target.checked })} />Send alerts and my digest to {p.email ?? "my email"}</label></div>
        <div className="space-y-2"><h2 className="font-black">WhatsApp</h2>
          <label className="inline-flex min-h-11 items-center gap-2 text-sm font-bold"><input type="checkbox" className="h-4 w-4" checked={p.whatsapp_opt_in} onChange={e => setForm({ ...p, whatsapp_opt_in: e.target.checked })} />I agree to receive work alerts on WhatsApp</label>
          <label className="block text-sm font-bold">My WhatsApp number<input className={input} inputMode="tel" maxLength={20} value={p.whatsapp_phone ?? ""} onChange={e => setForm({ ...p, whatsapp_phone: e.target.value })} placeholder="98XXXXXXXX" /></label></div>
      </section>
      <div className="flex flex-wrap items-center gap-3"><button type="button" className={btnDark} disabled={saving} onClick={save}>{saving ? "Saving…" : "Save my settings"}</button>{message ? <Notice tone={message.tone}>{message.text}</Notice> : null}</div>
      <section className="space-y-2 rounded-3xl border bg-white p-4"><h2 className="font-black">Push on this device</h2><p className="text-sm text-slate-600">{p.push_devices} device{p.push_devices === 1 ? "" : "s"} registered.</p><PushOnThisDevice publicKey={pushPublicKey} onChange={() => void r.reload()} /></section>
      <section className="space-y-2 rounded-3xl border bg-white p-4"><div className="flex items-center justify-between"><h2 className="font-black">What was sent to me lately</h2><Link href="/notifications/deliveries" className="text-sm font-bold underline">All deliveries</Link></div>
        {p.recent.length ? p.recent.map((d, n) => <p key={n} className="text-sm"><StateBadge state={d.state} /> {CHANNELS[d.channel]} · {d.title} · {indianDateTime(d.sent_at ?? d.at)}{d.reason ? <span className="text-slate-600"> · {d.reason}</span> : null}</p>) : <Empty>Nothing sent outside the app yet.</Empty>}</section>
    </> : null}
  </div>;
}

type Review = { days: number; rows: { notification_type: string; sent: number; opened: number; open_rate: number | null; act_now: number; escalated: number; last_at: string; mode: string; suppressed: number }[];
  escalation: { enabled: boolean; level1_minutes: number; level2_minutes: number } | null; escalations_recent: { title: string; level: number; roles: string[]; at: string }[] };
type Rules = { rules: { role: string; urgency: Urgency; required_channels: Channel[]; bypass_quiet_hours: boolean }[]; roles: string[]; escalation: { enabled: boolean; level1_minutes: number; level2_minutes: number } };
const MODE_LABEL: Record<string, string> = { active: "Active", digest_only: "Digest only", off: "Off" };
const labelType = (t: string) => t.replace(/^event\./, "").replace(/[._:]/g, " ");

export function ReviewClient() {
  const [days, setDays] = useState<7 | 30 | 90>(30);
  const r = useRead<Review>("review", { days });
  const rules = useRead<Rules>("rules_get", {});
  const [message, setMessage] = useState<{ tone: "ok" | "fail"; text: string } | null>(null);
  const [esc, setEsc] = useState<{ enabled: boolean; level1_minutes: number; level2_minutes: number } | null>(null);
  useEffect(() => { if (rules.data) setEsc(e => e ?? rules.data!.escalation); }, [rules.data]);
  async function run(p: Promise<{ success: boolean; error?: string }>, ok: string) { const res = await p; setMessage(res.success ? { tone: "ok", text: ok } : { tone: "fail", text: res.error ?? "Could not save." }); void r.reload(); void rules.reload(); }
  const actNow = (role: string) => rules.data?.rules.find(x => x.role === role && x.urgency === "act_now");
  return <div className="space-y-5">
    {message ? <Notice tone={message.tone}>{message.text}</Notice> : null}
    <section className="space-y-3 rounded-3xl border bg-white p-4">
      <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="font-black">Which alerts are opened</h2>
        <div className="flex gap-1" role="group" aria-label="Period">{([7, 30, 90] as const).map(d => <button key={d} type="button" className={d === days ? btnDark : btn} onClick={() => setDays(d)}>{d} days</button>)}</div></div>
      <p className="text-sm text-slate-600">Types nobody opens are noise. Send them to the daily digest, or switch them off. Escalations and digests always stay on.</p>
      {r.error ? <Notice tone="fail">{r.error}</Notice> : null}
      {r.loading && !r.data ? <Loading /> : null}
      {r.data ? r.data.rows.length ? <div className="overflow-x-auto"><table className="w-full min-w-[720px] text-sm"><thead><tr className="text-left text-xs uppercase text-slate-500"><th className="py-2">Type</th><th>Sent</th><th>Opened</th><th>Open rate</th><th>Act now</th><th>Escalated</th><th>Last</th><th>Setting</th></tr></thead>
        <tbody>{r.data.rows.map(x => <tr key={x.notification_type} className="border-t"><td className="py-2 font-bold capitalize">{labelType(x.notification_type)}</td><td className="tabular-nums">{x.sent}</td><td className="tabular-nums">{x.opened}</td>
          <td className={`tabular-nums font-bold ${x.open_rate !== null && x.open_rate < 20 ? "text-rose-700" : ""}`}>{x.open_rate === null ? "—" : `${x.open_rate}%`}</td><td className="tabular-nums">{x.act_now}</td><td className="tabular-nums">{x.escalated}</td><td>{indianDateTime(x.last_at)}</td>
          <td>{["escalation", "fyi_digest"].includes(x.notification_type) ? "Always on" : <select aria-label={`Setting for ${labelType(x.notification_type)}`} className={input} value={x.mode} onChange={e => run(commsCall("type_set", { notification_type: x.notification_type, mode: e.target.value }), `${labelType(x.notification_type)}: ${MODE_LABEL[e.target.value]}.`)}>
            {Object.entries(MODE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>}</td></tr>)}</tbody></table></div> : <Empty>No notifications in this period.</Empty> : null}
    </section>
    <section className="space-y-3 rounded-3xl border bg-white p-4">
      <h2 className="font-black">Escalation of act-now alerts nobody acknowledges</h2>
      {esc ? <div className="flex flex-wrap items-end gap-3">
        <label className="inline-flex min-h-11 items-center gap-2 text-sm font-bold"><input type="checkbox" className="h-4 w-4" checked={esc.enabled} onChange={e => setEsc({ ...esc, enabled: e.target.checked })} />Escalate</label>
        <label className="text-sm font-bold">To the supervisor after (minutes)<input type="number" min={5} max={480} className={input} value={esc.level1_minutes} onChange={e => setEsc({ ...esc, level1_minutes: Number(e.target.value) })} /></label>
        <label className="text-sm font-bold">To the manager after (minutes)<input type="number" min={10} max={1440} className={input} value={esc.level2_minutes} onChange={e => setEsc({ ...esc, level2_minutes: Number(e.target.value) })} /></label>
        <button type="button" className={btnDark} onClick={() => run(commsCall("escalation_set", esc), "Escalation saved.")}>Save</button></div> : <Loading />}
      {r.data?.escalations_recent.length ? <div className="space-y-1">{r.data.escalations_recent.map((x, n) => <p key={n} className="text-sm">Level {x.level} → {x.roles.map(v => v.replace(/_/g, " ")).join(", ")} · {x.title} · {indianDateTime(x.at)}</p>)}</div> : <Empty>No escalations yet.</Empty>}
    </section>
    <section className="space-y-3 rounded-3xl border bg-white p-4">
      <h2 className="font-black">Act-now channels each role must keep</h2>
      <p className="text-sm text-slate-600">People can add channels but not remove these. Push reaches a phone or browser at once.</p>
      {rules.data ? <div className="overflow-x-auto"><table className="w-full min-w-[560px] text-sm"><thead><tr className="text-left text-xs uppercase text-slate-500"><th className="py-2">Role</th>{(["push", "email", "whatsapp"] as Channel[]).map(c => <th key={c}>{CHANNELS[c]}</th>)}<th>Even in quiet hours</th></tr></thead>
        <tbody>{rules.data.roles.map(role => { const rule = actNow(role); const req = rule?.required_channels ?? []; const save = (channels: Channel[], bypass: boolean) => run(commsCall("rule_set", { role, urgency: "act_now", required_channels: channels, bypass_quiet_hours: bypass }), `${role.replace(/_/g, " ")} saved.`);
          return <tr key={role} className="border-t"><td className="py-2 font-bold capitalize">{role.replace(/_/g, " ")}</td>
            {(["push", "email", "whatsapp"] as Channel[]).map(c => <td key={c}><input type="checkbox" aria-label={`${role} requires ${CHANNELS[c]}`} className="h-5 w-5" checked={req.includes(c)} onChange={() => save(req.includes(c) ? req.filter(x => x !== c) : [...req, c], rule?.bypass_quiet_hours ?? false)} /></td>)}
            <td><input type="checkbox" aria-label={`${role} receives act-now in quiet hours`} className="h-5 w-5" checked={rule?.bypass_quiet_hours ?? false} onChange={e => save(req, e.target.checked)} /></td></tr>; })}</tbody></table></div> : rules.error ? <Notice tone="fail">{rules.error}</Notice> : <Loading />}
    </section>
  </div>;
}

type DeliveryRow = { id: string; channel: Channel; state: string; reason: string | null; attempts: number; created_at: string; sent_at: string | null; next_attempt_at: string; title: string; urgency: Urgency | null; recipient: string };
export function DeliveriesClient() {
  const [page, setPage] = useState(1); const [channel, setChannel] = useState(""); const [state, setState] = useState(""); const [mine, setMine] = useState(false);
  const payload: Record<string, unknown> = { page }; if (channel) payload.channel = channel; if (state) payload.state = state; if (mine) payload.mine = true;
  const r = useRead<{ rows: DeliveryRow[]; count: number; all: boolean }>("deliveries", payload);
  useLiveTables("deliveries", ["notification_deliveries"], () => { void r.reload(); });
  return <div className="space-y-4">
    <div className="grid gap-2 sm:grid-cols-3">
      <label className="text-sm font-bold">Channel<select className={input} value={channel} onChange={e => { setChannel(e.target.value); setPage(1); }}><option value="">All</option>{Object.entries(CHANNELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
      <label className="text-sm font-bold">State<select className={input} value={state} onChange={e => { setState(e.target.value); setPage(1); }}><option value="">All</option>{["queued", "held", "sending", "sent", "failed", "skipped"].map(s => <option key={s} value={s}>{s}</option>)}</select></label>
      {r.data?.all || mine ? <label className="inline-flex min-h-11 items-center gap-2 self-end text-sm font-bold"><input type="checkbox" className="h-4 w-4" checked={mine} onChange={e => { setMine(e.target.checked); setPage(1); }} />Only mine</label> : null}
    </div>
    {r.error ? <Notice tone="fail">{r.error}</Notice> : null}
    {r.loading && !r.data ? <Loading /> : null}
    {r.data ? <>
      <div className="overflow-x-auto rounded-3xl border bg-white"><table className="w-full min-w-[720px] text-sm"><thead><tr className="text-left text-xs uppercase text-slate-500"><th className="p-3">When</th><th>To</th><th>Alert</th><th>Channel</th><th>State</th></tr></thead>
        <tbody>{r.data.rows.map(d => <tr key={d.id} className="border-t"><td className="p-3 whitespace-nowrap">{indianDateTime(d.sent_at ?? d.created_at)}</td><td>{d.recipient}</td><td><UrgencyBadge urgency={d.urgency} /> {d.title}</td><td>{CHANNELS[d.channel]}</td>
          <td><StateBadge state={d.state} />{d.reason ? <p className="text-xs text-slate-600">{d.reason}</p> : null}{d.state === "held" ? <p className="text-xs text-slate-600">until {indianDateTime(d.next_attempt_at)}</p> : null}</td></tr>)}</tbody></table>
        {!r.data.rows.length ? <div className="p-4"><Empty>Nothing has been sent outside the app yet.</Empty></div> : null}</div>
      <Pager page={page} total={r.data.count} onPage={setPage} />
    </> : null}
  </div>;
}
