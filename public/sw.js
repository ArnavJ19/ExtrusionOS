/* FS-34: ExtrusionOS service worker. Static build files are served from the cache first; the floor screens are
   network-first with the last good copy kept for a dropped signal; everything else goes to the network, with an
   offline page when it cannot be reached. Data and writes are never cached: entries made offline go to the
   phone's own queue (IndexedDB) and are sent once with their request ID. Sign-out clears the kept pages.
   FS-127: act-now alerts arrive as Web Push messages (encrypted by the server, VAPID-signed); a tap opens the record. */
const VERSION = "eos-sw-v1";
const STATIC = `${VERSION}-static`;
const PAGES = `${VERSION}-pages`;
const OFFLINE_URL = "/offline.html";
const FLOOR_PAGES = [/^\/floor(\/|$)/, /^\/safety\/new$/, /^\/safety\/checklists$/, /^\/mobile(\/|$)/, /^\/production\/workstation$/];

self.addEventListener("install", event => {
  event.waitUntil(caches.open(STATIC).then(cache => cache.addAll([OFFLINE_URL, "/icons/icon-192.png", "/icons/icon-512.png"])).then(() => self.skipWaiting()));
});

self.addEventListener("activate", event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => !k.startsWith(VERSION)).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener("message", event => {
  if (event.data && event.data.type === "clear-pages") event.waitUntil(caches.delete(PAGES));
  // A dealer counter asks for its pages by name; they are kept with their scripts until sign-out.
  if (event.data && event.data.type === "keep-pages" && Array.isArray(event.data.urls)) event.waitUntil(keepPages(event.data.urls).then(kept => event.ports[0] && event.ports[0].postMessage({ kept })));
});

const DEALER_PAGES = /^\/ims(\/(floor|counter|scan|picking|offline|documents\/[0-9a-f-]{36}))$/;
async function keepPages(urls) {
  const pages = await caches.open(PAGES), files = await caches.open(STATIC);
  let kept = 0;
  for (const path of urls.filter(u => typeof u === "string" && DEALER_PAGES.test(u)).slice(0, 40)) {
    try {
      const response = await fetch(path, { credentials: "same-origin", headers: { accept: "text/html" } });
      if (!response.ok || response.redirected || response.type !== "basic") { await pages.delete(path); continue; }
      const html = await response.clone().text();
      await pages.put(path, response); kept++;
      const wanted = [...new Set(html.match(/\/_next\/static\/[^"'\\\s<>)]+/g) || [])];
      await Promise.all(wanted.map(async file => { if (!(await files.match(file))) { const r = await fetch(file).catch(() => null); if (r && r.ok) await files.put(file, r); } }));
    } catch { /* the page kept earlier stays */ }
  }
  return kept;
}

self.addEventListener("fetch", event => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/auth") || request.headers.get("RSC") || request.headers.get("Next-Router-State-Tree")) return;

  if (url.pathname.startsWith("/_next/static/") || url.pathname.startsWith("/icons/") || url.pathname.startsWith("/fonts/")) {
    event.respondWith(caches.open(STATIC).then(async cache => {
      const hit = await cache.match(request);
      if (hit) return hit;
      const response = await fetch(request);
      if (response.ok) cache.put(request, response.clone());
      return response;
    }));
    return;
  }

  if (request.mode === "navigate") {
    const dealer = url.pathname === "/ims" || url.pathname.startsWith("/ims/");
    const keep = url.pathname !== "/floor/adoption" && FLOOR_PAGES.some(rule => rule.test(url.pathname));
    event.respondWith((async () => {
      try {
        const response = await fetch(request);
        // Keep only a real page for this path (never a redirect to sign-in or an error page).
        if (keep && response.ok && !response.redirected && response.type === "basic") (await caches.open(PAGES)).put(url.pathname, response.clone());
        return response;
      } catch {
        const pages = keep || dealer ? await caches.open(PAGES) : null;
        const kept = pages ? await pages.match(url.pathname) : undefined;
        if (!kept && dealer && await pages.match("/ims/offline")) return Response.redirect("/ims/offline", 302);
        return kept || (await caches.match(OFFLINE_URL)) || new Response("Offline", { status: 503, headers: { "Content-Type": "text/plain" } });
      }
    })());
  }
});

self.addEventListener("push", event => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch { data = { body: event.data ? event.data.text() : "" }; }
  const title = typeof data.title === "string" && data.title ? data.title.slice(0, 120) : "ExtrusionOS alert";
  const url = typeof data.url === "string" && data.url.startsWith("/") ? data.url : "/notifications";
  event.waitUntil(self.registration.showNotification(title, {
    body: typeof data.body === "string" ? data.body.slice(0, 300) : "", tag: typeof data.tag === "string" ? data.tag : undefined, renotify: Boolean(data.tag),
    icon: "/icons/icon-192.png", badge: "/icons/icon-192.png", data: { url }
  }));
});

self.addEventListener("notificationclick", event => {
  event.notification.close();
  const target = new URL((event.notification.data && event.notification.data.url) || "/notifications", self.location.origin).href;
  event.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(windows => {
    for (const w of windows) if (w.url === target && "focus" in w) return w.focus();
    const any = windows.find(w => "navigate" in w);
    if (any) return any.navigate(target).then(w => w && w.focus());
    return self.clients.openWindow(target);
  }));
});
