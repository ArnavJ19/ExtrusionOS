import { phoneForget } from "@/lib/trade/phone-alerts";

// FS-34: on sign-out a shared floor device forgets the pages, station data and operator it kept for offline use, so
// the next person never sees the previous person's screens. Queued entries stay: they belong to their owner and are
// sent when that person signs in again (lib/offline/queue.ts keys them by company and employee).
export function clearFloorDeviceData() {
  phoneForget();   // a dealer person's phone alerts end with the sign-out
  try { indexedDB.deleteDatabase("ims-offline-copy"); } catch { /* storage blocked */ }   // the dealer counter's copy of prices, stock and customers
  try { navigator.serviceWorker?.controller?.postMessage({ type: "clear-pages" }); } catch { /* no service worker */ }
  for (const store of [globalThis.localStorage, globalThis.sessionStorage]) {
    try {
      if (!store) continue;
      const keys: string[] = [];
      for (let n = 0; n < store.length; n++) { const k = store.key(n); if (k && /^(eos-floor-(cache|operator|press)|ims-draft):/.test(k)) keys.push(k); }
      keys.forEach(k => store.removeItem(k));
    } catch { /* storage blocked */ }
  }
}
