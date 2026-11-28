/* ExtrusionOS service worker. FS-127: act-now alerts arrive as Web Push messages (encrypted by the server, VAPID-signed);
   a tap opens the record. */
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
