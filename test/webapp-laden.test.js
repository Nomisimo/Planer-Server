// Web-App schnell ausliefern: Komprimierung, ETag und der Service Worker, der zuerst die gespeicherte App zeigt
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { starteServer } from "../src/server.js";
import { kodierung, unveraendert } from "../src/komprimieren.js";

const html = (v) => `<!DOCTYPE html><html><head><title>${v}</title></head><body>${"Antje ".repeat(2000)}</body></html>`;

test("Web-App und JSON kommen komprimiert, unverändert reicht 304", async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "laden-"));
  const srv = await starteServer({ port: 0, dataDir, host: "127.0.0.1", lernen: { adminName: "Momo", adminPasswort: "geheim-123" } });
  const B = `http://127.0.0.1:${srv.port}`;
  const datei = path.join(dataDir, "lernen", "app.html");
  try {
    fs.writeFileSync(datei, html("eins"));
    const hole = (h = {}) => fetch(B + "/lernen", { headers: h });
    for (const art of ["br", "gzip"]) {
      const r = await hole({ "Accept-Encoding": art });
      assert.equal(r.headers.get("content-encoding"), art);
      assert.ok(+r.headers.get("content-length") < 1000);
      assert.equal(await r.text(), html("eins"));
    }
    const roh = await hole({ "Accept-Encoding": "identity" });
    assert.equal(roh.headers.get("content-encoding"), null);
    assert.equal(await roh.text(), html("eins"));
    const etag = roh.headers.get("etag");
    const gleich = await hole({ "If-None-Match": etag });
    assert.equal(gleich.status, 304);
    assert.equal(await gleich.text(), "");
    // Neue Fassung: neuer ETag, neuer Inhalt
    fs.writeFileSync(datei, html("zwei!"));
    const neu = await hole({ "If-None-Match": etag });
    assert.equal(neu.status, 200);
    assert.notEqual(neu.headers.get("etag"), etag);
    assert.equal(await neu.text(), html("zwei!"));

    const an = await (await fetch(B + "/api/lernen/anmelden", { method: "POST", body: JSON.stringify({ name: "Momo", passwort: "geheim-123" }) })).json();
    const auth = { Authorization: `Bearer ${an.token}` };
    const wert = { q: "ä".repeat(5000) };
    await fetch(B + "/api/lernen/fortschritt", { method: "POST", headers: auth, body: JSON.stringify({ aenderungen: [{ liste: "cards", id: "c", wert }] }) });
    const f = await fetch(B + "/api/lernen/fortschritt", { headers: { ...auth, "Accept-Encoding": "br" } });
    assert.equal(f.headers.get("content-encoding"), "br");
    assert.equal((await f.json()).lists.cards.c.q, wert.q);
    assert.equal((await fetch(B + "/health")).headers.get("content-encoding"), null); // klein bleibt, wie es ist
  } finally { await srv.stop(); }
});

test("Accept-Encoding und If-None-Match lesen", () => {
  const k = (a) => kodierung({ headers: { "accept-encoding": a } });
  assert.equal(k("gzip, deflate, br"), "br");
  assert.equal(k("gzip;q=1.0, br;q=0"), "gzip");
  assert.equal(k("identity"), "");
  assert.equal(kodierung({ headers: {} }), "");
  const u = (t) => unveraendert({ headers: { "if-none-match": t } }, '"abc"');
  for (const t of ['"abc"', 'W/"abc"', '"abc-gzip"', '"x", "abc"']) assert.ok(u(t), t);
  for (const t of ['"abd"', "", undefined]) assert.ok(!u(t), String(t));
});

// Service Worker mit nachgebautem Cache und Netz
const worker = () => {
  const lager = new Map(), hoerer = {}, post = [], anfragen = [];
  const key = (k) => (typeof k === "string" ? k : new URL(k.url).pathname);
  const cache = {
    match: async (k) => lager.get(key(k))?.clone(), put: async (k, r) => void lager.set(key(k), r),
    delete: async (k) => lager.delete(key(k)), add: async () => {},
  };
  const w = { netz: null, lager, post, anfragen };
  const self = { addEventListener: (n, f) => { hoerer[n] = f; }, skipWaiting() {}, registration: {}, clients: { matchAll: async () => [{ postMessage: (m) => post.push(m) }] } };
  vm.runInNewContext(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "lernen-dateien", "sw.js"), "utf8"), {
    self, location: new URL("https://p.test/lernen/sw.js"), URL, Response, Request, setTimeout, clearTimeout,
    caches: { open: async () => cache, match: cache.match, keys: async () => [] },
    fetch: async (r, o = {}) => { anfragen.push(o); return w.netz(r, o); },
  });
  w.hole = async (pfad, { method = "GET", cache: c = "default" } = {}) => {
    let antwort; const warten = [];
    hoerer.fetch({ request: { url: "https://p.test" + pfad, method, cache: c }, respondWith: (p) => { antwort = p; }, waitUntil: (p) => warten.push(p) });
    const r = antwort && (await antwort);
    await Promise.all(warten);
    await new Promise((ok) => setTimeout(ok, 5));
    return r && r.text();
  };
  return w;
};
const seite = (text, etag) => new Response(text, { headers: { "Content-Type": "text/html; charset=utf-8", ...(etag ? { ETag: etag } : {}) } });

test("Service Worker: gespeicherte App sofort, neue Fassung im Hintergrund mit Hinweis", async () => {
  const w = worker();
  w.netz = () => seite("eins", '"1"');
  assert.equal(await w.hole("/lernen"), "eins"); // noch nichts gespeichert: Netz
  w.netz = (r, o) => (assert.equal(o.headers["If-None-Match"], '"1"'), new Response(null, { status: 304 }));
  assert.equal(await w.hole("/lernen"), "eins");
  assert.equal(w.post.length, 0);
  w.netz = () => seite("zwei", '"2"');
  assert.equal(await w.hole("/lernen"), "eins");
  assert.equal(w.post[0].art, "app-neu");
  w.netz = () => { throw new TypeError("offline"); };
  assert.equal(await w.hole("/lernen"), "zwei");
  // Fehlerseite eines Proxys ersetzt die App nicht
  w.netz = () => new Response("Bad Gateway", { status: 502, headers: { "Content-Type": "text/html" } });
  await w.hole("/lernen");
  assert.equal(await w.hole("/lernen"), "zwei");
});

test("Service Worker: Neuladen und ein Update durch den Admin holen die neue Fassung gleich", async () => {
  const w = worker();
  w.netz = () => seite("eins", '"1"');
  await w.hole("/lernen");
  w.netz = () => seite("zwei", '"2"');
  assert.equal(await w.hole("/lernen", { cache: "no-cache" }), "zwei");
  w.netz = () => new Response("{}");
  await w.hole("/api/lernen/app/update", { method: "POST" });
  w.netz = () => seite("drei", '"3"');
  assert.equal(await w.hole("/lernen"), "drei");
  assert.equal(await w.hole("/api/lernen/fortschritt", { method: "POST" }), undefined); // läuft am Service Worker vorbei
});
