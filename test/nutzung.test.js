import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { starteServer } from "../src/server.js";
import { ortszeit, plusTage } from "../src/mitteilungen/fakten.js";
import { erstelleNutzung, geraetAus } from "../src/nutzung.js";

const heute = ortszeit(new Date(), "Europe/Berlin").datum;
const tag = (n) => plusTage(heute, -n);

const umgebung = async (vorbereiten = () => {}) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "nutzung-"));
  fs.mkdirSync(path.join(dataDir, "lernen"));
  vorbereiten(path.join(dataDir, "lernen"));
  const start = () => starteServer({ port: 0, dataDir, host: "127.0.0.1", lernen: { adminName: "Momo", adminPasswort: "geheim-123" } });
  let srv = await start();
  const req = async (method, p, body, token, ua) => {
    const r = await fetch(`http://127.0.0.1:${srv.port}/api/lernen${p}`, { method, headers: { "Content-Type": "application/json", ...(ua ? { "User-Agent": ua } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: r.status, body: await r.json() };
  };
  const anmelden = async (name, passwort = "lernen-123", ua) => (await req("POST", "/anmelden", { name, passwort }, null, ua)).body.token;
  return { req, anmelden, dataDir, datei: (n) => JSON.parse(fs.readFileSync(path.join(dataDir, "lernen", n), "utf8")), neustart: async () => { await srv.stop(); srv = await start(); }, ende: () => srv.stop() };
};

test("Super-Admin: alle bisherigen Admins werden es einmalig, neue Admins nicht", async () => {
  const u = await umgebung((d) => fs.writeFileSync(path.join(d, "konten.json"), JSON.stringify([{ id: "k1", name: "Ada", rolle: "admin" }, { id: "k2", name: "Bo", rolle: "admin" }, { id: "k3", name: "Cem", rolle: "lernen", super: true }])));
  try {
    const supers = () => u.datei("konten.json").filter((k) => k.rolle === "admin" && k.super).map((k) => k.name);
    assert.deepEqual(supers(), ["Ada", "Bo"]);
    const k = u.datei("konten.json");
    k.push({ id: "k4", name: "Dana", rolle: "admin" });
    fs.writeFileSync(path.join(u.dataDir, "lernen", "konten.json"), JSON.stringify(k));
    await u.neustart();
    assert.deepEqual(supers(), ["Ada", "Bo"]);
  } finally { await u.ende(); }
});

test("Nutzerdaten, Sicherung und Super-Rechte nur für Super-Admins, einer bleibt immer", async () => {
  const u = await umgebung();
  try {
    const s = await u.anmelden("Momo", "geheim-123");
    const ich = (await u.req("GET", "/ich", null, s)).body.konto;
    assert.deepEqual([ich.rolle, ich.super], ["admin", true]);
    const adm = (await u.req("POST", "/konten", { name: "Admin2", passwort: "lernen-123", rolle: "admin" }, s)).body;
    const lea = (await u.req("POST", "/konten", { name: "Lea", passwort: "lernen-123", super: true }, s)).body;
    assert.deepEqual([adm.super, lea.super], [undefined, undefined]);
    const a = await u.anmelden("Admin2"), l = await u.anmelden("Lea");

    for (const t of [a, l]) {
      for (const [m, p, b] of [["GET", "/nutzer"], ["GET", "/nutzung?zeitraum=woche"], ["GET", "/sicherung"], ["POST", "/sicherung", {}], ["POST", "/sicherung/pruefen", {}], ["PUT", "/app", { html: "<!doctype html>" }]]) assert.equal((await u.req(m, p, b, t)).status, 403, `${m} ${p}`);
    }
    assert.equal((await u.req("GET", "/nutzer")).status, 401);
    // Ein Admin verwaltet weiter Lernkonten, kommt aber nicht an Super-Admins und ernennt keine
    assert.equal((await u.req("GET", "/konten", null, a)).status, 200);
    assert.equal((await u.req("PUT", `/konten/${lea.id}`, { moodle: true }, a)).status, 200);
    for (const b of [{ passwort: "neu-neu-123" }, { rolle: "lernen" }, { super: false }]) assert.equal((await u.req("PUT", `/konten/${ich.id}`, b, a)).status, 403);
    assert.equal((await u.req("DELETE", `/konten/${ich.id}`, null, a)).status, 403);
    assert.equal((await u.req("PUT", `/konten/${adm.id}`, { super: true }, a)).status, 403);
    assert.equal((await u.req("POST", "/konten", { name: "X2", passwort: "lernen-123", rolle: "admin", super: true }, a)).status, 403);

    assert.equal((await u.req("PUT", `/konten/${ich.id}`, { super: false }, s)).status, 409);
    assert.equal((await u.req("PUT", `/konten/${ich.id}`, { rolle: "lernen" }, s)).status, 409);
    assert.equal((await u.req("PUT", `/konten/${lea.id}`, { super: true }, s)).status, 400);
    assert.equal((await u.req("PUT", `/konten/${adm.id}`, { super: true }, s)).body.super, true);
    assert.equal((await u.req("GET", "/nutzer", null, a)).status, 200);
    // Ältere Apps schicken nur die Rolle: Damit fällt auch der Zusatz weg
    assert.equal((await u.req("PUT", `/konten/${adm.id}`, { rolle: "lernen" }, s)).body.super, undefined);
    assert.equal((await u.req("PUT", `/konten/${adm.id}`, { rolle: "admin" }, s)).body.super, undefined);
    assert.equal((await u.req("GET", "/nutzer", null, a)).status, 403);
  } finally { await u.ende(); }
});

test("Nutzer: Statistik, Sterne und Geräte ohne Schlüssel", async () => {
  const u = await umgebung();
  try {
    const s = await u.anmelden("Momo", "geheim-123");
    await u.req("POST", "/konten", { name: "Lea", passwort: "lernen-123" }, s);
    const l = await u.anmelden("Lea", "lernen-123", "Mozilla/5.0 (Windows NT 10.0) Chrome/130.0 Safari/537.36");
    await u.anmelden("Lea", "lernen-123", "Mozilla/5.0 (iPhone; CPU iPhone OS 19_0) Safari/604.1");
    await u.req("GET", "/ich?geraet=Windows&app=0.20.0&art=pc", null, l);
    await u.req("POST", "/fortschritt", { aenderungen: [
      { liste: "days", id: heute, wert: { n: 10, ok: 7, passe: 2, fresh: 4, sek: 600 } }, { liste: "days", id: tag(6), wert: { n: 5, ok: 5 } },
      { liste: "days", id: tag(7), wert: { n: 1, ok: 0 } }, { liste: "days", id: tag(40), wert: { n: 100, ok: 50 } }, { liste: "state", id: "x", wert: { fsrs: {}, last: new Date().toISOString() } },
    ] }, l);
    const r = await u.req("GET", "/nutzer", null, s);
    const lea = r.body.nutzer.find((k) => k.name === "Lea");
    assert.deepEqual([lea.heute.n, lea.woche.n, lea.monat.n, lea.gesamt.n], [10, 15, 16, 116]);
    assert.deepEqual(lea.heute, { n: 10, ok: 7, passe: 2, neu: 4, sek: 600 });
    assert.deepEqual([lea.zuletztGelernt, lea.geuebt, lea.sterne], [heute, 1, { anzahl: 0, schnitt: null }]);
    assert.deepEqual(lea.geraete.map((g) => [g.name, g.app, g.art]).sort(), [["Windows", "0.20.0", "pc"], ["iPhone", undefined, undefined]]);
    assert.ok(lea.zuletztAktiv);
    assert.ok(!/hash|salt|konto"|bis"|ziel/.test(JSON.stringify(r.body)));
  } finally { await u.ende(); }
});

test("Gerätenamen aus der Browser-Kennung", () => {
  assert.equal(geraetAus("Mozilla/5.0 (Macintosh) Chrome/130 Electron/33 Safari/537"), "Mac");
  assert.equal(geraetAus("Mozilla/5.0 (Linux; Android 15) Chrome/130 Safari/537"), "Android, Chrome");
  assert.equal(geraetAus(undefined), "Unbekanntes Gerät");
});

// Auswertung ohne HTTP: Lernstände direkt
const auswerten = (staende, { aufgaben = {}, mit = () => {} } = {}) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nutzung-"));
  const n = erstelleNutzung({ dir, konten: () => staende.map((_, i) => ({ id: `k${i}`, name: `Geheim${i}`, rolle: "lernen" })), lernstand: (id) => ({ settings: {}, lists: { state: {}, ...staende[+id.slice(1)] } }), aufgaben: () => aufgaben, sterne: () => [], anmeldungen: () => [], mitteilungen: () => [] });
  mit(n);
  return { n, dir };
};
const lern = (...tage) => ({ days: Object.fromEntries(tage) });

test("Auswertung: Summen, Vergleich mit davor, keine Namen, unter drei Personen keine Zahlen", () => {
  const { n } = auswerten([
    lern([heute, { n: 10, ok: 8, passe: 1, sek: 300 }], [tag(8), { n: 4, ok: 4 }]),
    lern([heute, { n: 10, ok: 4 }], [tag(9), { n: 4, ok: 0 }]),
    lern([tag(1), { n: 5, ok: 3, sek: 60 }], [tag(10), { n: 4, ok: 2 }]),
    lern(),
  ]);
  assert.deepEqual(n.auswertung("heute"), { zeitraum: "heute", von: heute, bis: heute, min: 3, zuWenige: true });
  const w = n.auswertung("woche");
  assert.deepEqual([w.gesamt.personen, w.gesamt.n, w.gesamt.ok, w.gesamt.passe, w.gesamt.sek, w.gesamt.zeitAnteil], [3, 25, 15, 1, 360, 0.62]);
  assert.deepEqual([w.vorher.n, w.vorher.ok, w.vorher.gewichtet], [12, 6, null]);
  assert.equal(w.verlauf.length, 7);
  assert.deepEqual(w.verlauf.at(-1), { tag: heute, verdeckt: true });
  assert.ok(!/Geheim|"k\d/.test(JSON.stringify(w)));
  assert.throws(() => n.auswertung("jahr"), { status: 400 });
  assert.throws(() => n.auswertung("toString"), { status: 400 });
});

test("Auswertung: ein einzelner verdeckter Tag lässt sich nicht aus der Summe ausrechnen", () => {
  const { n } = auswerten([0, 1, 2, 3].map((i) => lern([heute, { n: 5, ok: 5 }], ...(i < 3 ? [[tag(1), { n: 5, ok: 5 }]] : []), ...(i ? [] : [[tag(2), { n: 9, ok: 1 }]]))));
  const v = n.auswertung("woche").verlauf;
  assert.deepEqual(v.filter((x) => x.verdeckt).map((x) => x.tag), [tag(2), tag(1)]);
  assert.equal(v.at(-1).n, 20);
});

test("Auswertung: Lernfelder ab drei Personen, neu gewichtete Aufgaben ohne Konto", () => {
  const st = (id, lastRating, last = new Date().toISOString()) => [id, { fsrs: {}, last, lastRating }];
  const person = (...state) => ({ ...lern([heute, { n: 2, ok: 1 }]), state: Object.fromEntries(state) });
  const { n, dir } = auswerten([person(st("a", 1), st("b", 3)), person(st("a", 3)), person(st("s", 1), st("a", 3, "2020-01-01T00:00:00Z"))], {
    aufgaben: { a: { id: "a", lf: "lf1" }, b: { id: "b", lf: "lf2" }, c: { id: "c", stateId: "s", lf: "lf1" } },
    mit: (x) => { x.gewichtet("a", 12); x.gewichtet("a", -4); x.gewichtet("b", -3); },
  });
  const h = n.auswertung("heute");
  assert.deepEqual(h.lernfelder, [{ lf: "lf1", n: 3, ok: 1 }]);
  assert.deepEqual(h.gewichtet, { aufgaben: 2, antworten: 3, schwerer: 1, leichter: 1, seit: heute });
  n.stop();
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, "nutzung.json"), "utf8")).tage[heute], { antworten: 3, aufgaben: { a: 8, b: -3 } });
});
