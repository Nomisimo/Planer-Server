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
