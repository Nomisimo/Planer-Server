// Service Worker der Prüfungsplaner-Web-App (/lernen): merkt sich die App,
// damit sie auch ohne Netz startet. Erst Netz (immer die neueste Fassung), ohne Netz der gespeicherte Stand.
// Die Schnittstelle /api/... läuft nie über den Cache: den Lernstand hält die App selbst zwischengespeichert.
const CACHE = "pruefungsplaner-v1";
const APP = "/lernen";
const DATEIEN = [APP, "/lernen/manifest.webmanifest", "/lernen/icon-192.png", "/lernen/icon-512.png", "/lernen/apple-touch-icon.png"];

self.addEventListener("install", (e) => {
  self.skipWaiting();
  e.waitUntil(caches.open(CACHE).then((c) => Promise.all(DATEIEN.map((u) => c.add(new Request(u, { cache: "reload" })).catch(() => {})))));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k.startsWith("pruefungsplaner-") && k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

const mitFrist = (p, ms) => new Promise((ok, nein) => { const t = setTimeout(() => nein(new Error("Zeitüberschreitung")), ms); p.then((r) => (clearTimeout(t), ok(r)), (f) => (clearTimeout(t), nein(f))); });

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const u = new URL(req.url);
  // Schriften von Google: einmal laden, dann aus dem Cache
  if (u.hostname === "fonts.googleapis.com" || u.hostname === "fonts.gstatic.com") {
    e.respondWith(caches.open(CACHE).then((c) => c.match(req).then((hit) => hit || fetch(req).then((r) => (c.put(req, r.clone()), r)))).catch(() => fetch(req)));
    return;
  }
  if (u.origin !== location.origin) return;
  const pfad = u.pathname.replace(/\/$/, "");
  if (!DATEIEN.includes(pfad)) return;
  e.respondWith(
    mitFrist(fetch(req), 6000)
      .then((r) => {
        if (r.ok) { const k = r.clone(); caches.open(CACHE).then((c) => c.put(pfad, k)); }
        return r;
      })
      .catch(() => caches.match(pfad).then((hit) => hit || Response.error())),
  );
});

// Mitteilungen (Web Push): immer eine Mitteilung zeigen, sonst sperrt der Browser den Empfang.
// Die Nutzlast folgt Declarative Web Push { web_push: 8030, notification: { title, body, navigate, tag }, id, ziel }.
const ZIEL = /^[a-z]+(\/[a-z-]+)?$/;
self.addEventListener("push", (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = {}; }
  const n = (d && d.notification) || {};
  const ziel = typeof d.ziel === "string" && ZIEL.test(d.ziel) ? d.ziel : "heute";
  const titel = typeof n.title === "string" && n.title ? n.title.slice(0, 80) : "Prüfungsplaner";
  const text = typeof n.body === "string" && n.body ? n.body.slice(0, 200) : "Es gibt etwas Neues für dich.";
  e.waitUntil(self.registration.showNotification(titel, {
    body: text,
    tag: typeof n.tag === "string" ? n.tag.slice(0, 40) : "pruefungsplaner",
    icon: "/lernen/icon-192.png",
    badge: "/lernen/icon-192.png",
    lang: "de",
    data: { ziel },
  }));
});

// Antippen: offenes Fenster der App nach vorn holen und dorthin schicken, sonst die App an der Stelle öffnen.
// Nur eigene Seiten unter /lernen, nie eine Adresse aus der Nutzlast.
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const z = e.notification.data && e.notification.data.ziel;
  const ziel = typeof z === "string" && ZIEL.test(z) ? z : "heute";
  e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((liste) => {
    const offen = liste.find((c) => { try { const u = new URL(c.url); return u.origin === location.origin && u.pathname.replace(/\/$/, "") === APP; } catch { return false; } });
    if (offen) {
      offen.postMessage({ art: "mitteilung", ziel });
      return offen.focus();
    }
    return self.clients.openWindow(`${APP}#${ziel}`);
  }));
});
