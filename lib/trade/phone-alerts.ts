// Alerts on this phone or computer. The browser gives the address; the database keeps it for the signed-in person.
const MARK = "ims-phone-alerts";
export type PhoneState = "unsupported" | "denied" | "on" | "off";
const bytes = (key: string) => { const s = atob(key.replace(/-/g, "+").replace(/_/g, "/")); return Uint8Array.from(s, c => c.charCodeAt(0)); };
const text = (b: ArrayBuffer | null) => btoa(String.fromCharCode(...new Uint8Array(b ?? new ArrayBuffer(0)))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const mark = (on: boolean) => { try { if (on) localStorage.setItem(MARK, "1"); else localStorage.removeItem(MARK); } catch { /* storage blocked */ } };
const current = async () => (await (await navigator.serviceWorker.getRegistration("/"))?.pushManager.getSubscription()) ?? null;

export async function phoneState(): Promise<PhoneState> {
  if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) return "unsupported";
  if (Notification.permission === "denied") return "denied";
  return await current().catch(() => null) ? "on" : "off";
}
export async function phoneOn(publicKey: string): Promise<{ endpoint: string; p256dh: string; auth: string; user_agent: string } | PhoneState> {
  const asked = await Notification.requestPermission(); if (asked !== "granted") return asked === "denied" ? "denied" : "off";
  const reg = await navigator.serviceWorker.register("/sw.js", { scope: "/" }); await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes(publicKey) }); mark(true);
  return { endpoint: sub.endpoint, p256dh: text(sub.getKey("p256dh")), auth: text(sub.getKey("auth")), user_agent: navigator.userAgent.slice(0, 300) };
}
/** Ends the alerts on this device and gives its address, so the record can be closed too. */
export async function phoneOff(): Promise<string | null> { const sub = await current(); mark(false); if (!sub) return null; await sub.unsubscribe(); return sub.endpoint; }
/** At sign-out: the next person at this device must not see the last person's alerts. The push service then reports the address as gone. */
export function phoneForget() { try { if (localStorage.getItem(MARK)) void phoneOff().catch(() => undefined); } catch { /* storage blocked */ } }
/** "Chrome on Android": enough to know one's own phones apart. */
export const deviceName = (agent: string | null) => { const a = agent ?? "", b = /Edg\//.test(a) ? "Edge" : /SamsungBrowser/.test(a) ? "Samsung Internet" : /Firefox/.test(a) ? "Firefox" : /Chrome|CriOS/.test(a) ? "Chrome" : /Safari/.test(a) ? "Safari" : "", o = /Android/.test(a) ? "Android" : /iPhone|iPad/.test(a) ? "iPhone" : /Windows/.test(a) ? "Windows" : /Mac OS/.test(a) ? "Mac" : /Linux/.test(a) ? "Linux" : ""; return [b, o].filter(Boolean).join(", ") || "Phone"; };
