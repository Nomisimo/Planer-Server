import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { starteServer } from "../src/server.js";

const umgebung = async (lernen = {}, opts = {}) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "lernen-"));
  const start = () => starteServer({ port: 0, dataDir, host: "127.0.0.1", lernen: { adminName: "Momo", adminPasswort: "geheim-123", ...lernen }, ...opts });
  let srv = await start();
  const req = async (p, { token, ...init } = {}) => {
    const r = await fetch(`http://127.0.0.1:${srv.port}${p}`, { ...init, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) } });
    const text = await r.text();
    let body; try { body = JSON.parse(text); } catch { body = text; }
    return { status: r.status, body };
  };
  const post = (p, body, token, method = "POST") => req(p, { method, body: JSON.stringify(body), token });
  const anmelden = async (name, passwort) => (await post("/api/lernen/anmelden", { name, passwort })).body.token;
  const neustart = async () => { await srv.stop(); srv = await start(); };
  return { req, post, anmelden, neustart, dataDir, ende: () => srv.stop() };
};

test("Konten: Admin aus Umgebung, nur Admin legt an, falsches Passwort und Fremdzugriff scheitern", async () => {
  const u = await umgebung({}, { authToken: "lan-token" });
  try {
    assert.equal((await u.post("/api/lernen/anmelden", { name: "Momo", passwort: "falsch-123" })).status, 401);
    const admin = await u.anmelden("momo", "geheim-123");
    assert.ok(admin);
    assert.equal((await u.req("/api/lernen/ich", { token: admin })).body.konto.rolle, "admin");
    assert.equal((await u.req("/api/lernen/ich")).status, 401);

    const k = await u.post("/api/lernen/konten", { name: "Lea", passwort: "lernen-123" }, admin);
    assert.equal(k.status, 201);
    assert.equal(k.body.hash, undefined);
    assert.equal((await u.post("/api/lernen/konten", { name: "lea", passwort: "lernen-123" }, admin)).status, 409);
    assert.equal((await u.post("/api/lernen/konten", { name: "Kurz", passwort: "123" }, admin)).status, 400);

    const lea = await u.anmelden("Lea", "lernen-123");
    assert.equal((await u.req("/api/lernen/konten", { token: lea })).status, 403);
    assert.equal((await u.post("/api/lernen/konten", { name: "X1", passwort: "abcdefgh" }, lea)).status, 403);

    // Passwort neu setzen meldet bestehende Sitzungen ab
    await u.post(`/api/lernen/konten/${k.body.id}`, { passwort: "neu-neu-123" }, admin, "PUT");
    assert.equal((await u.req("/api/lernen/ich", { token: lea })).status, 401);
    assert.ok(await u.anmelden("Lea", "neu-neu-123"));

    // AUTH_TOKEN schützt weiter die übrigen Wege
    assert.equal((await u.req("/api/apps")).status, 401);

    // Der letzte Admin bleibt Admin, das eigene Konto bleibt bestehen
    const ich = (await u.req("/api/lernen/ich", { token: admin })).body.konto;
    assert.equal((await u.post(`/api/lernen/konten/${ich.id}`, { rolle: "lernen" }, admin, "PUT")).status, 409);
    assert.equal((await u.req(`/api/lernen/konten/${ich.id}`, { method: "DELETE", token: admin })).status, 409);

    // Nach Neustart gilt das Token weiter
    await u.neustart();
    assert.equal((await u.req("/api/lernen/ich", { token: admin })).status, 200);
  } finally { await u.ende(); }
});

test("Zu viele Fehlversuche sperren die IP für 15 Minuten", async () => {
  const u = await umgebung();
  try {
    for (let i = 0; i < 10; i++) await u.post("/api/lernen/anmelden", { name: "Momo", passwort: "falsch-" + i });
    assert.equal((await u.post("/api/lernen/anmelden", { name: "Momo", passwort: "geheim-123" })).status, 429);
  } finally { await u.ende(); }
});

test("Aufgaben: Import durch alle, Korrektur erhöht Version und landet im Log, fremde Aufgaben bleiben geschützt", async () => {
  const u = await umgebung();
  try {
    const admin = await u.anmelden("Momo", "geheim-123");
    await u.post("/api/lernen/konten", { name: "Lea", passwort: "lernen-123" }, admin);
    await u.post("/api/lernen/konten", { name: "Ben", passwort: "lernen-123" }, admin);
    const lea = await u.anmelden("Lea", "lernen-123");
    const ben = await u.anmelden("Ben", "lernen-123");

    const basis = [
      { id: "b001", type: "card", lf: "lf8", topic: "Ohm", q: "U = ?", a: "R · I", erkl: "Ohmsches Gesetz", autor: "Grundbestand", agent: "Claude", calc: true, ergebnis: { wert: 7.25, einheit: "A" } },
      { id: "m001", type: "mc", lf: "lf8", topic: "Ohm", q: "Einheit von R?", a: "Ohm", options: ["Ohm", "Volt", "Watt"] },
      { id: "kaputt", type: "card", q: "ohne Lösung" },
    ];
    const imp = await u.post("/api/lernen/aufgaben/import", { aufgaben: basis }, admin);
    assert.deepEqual(imp.body, { neu: 2, aktualisiert: 0, grafik: 0, unveraendert: 0, fremd: [], fehlerhaft: ["kaputt"] });
    assert.equal((await u.post("/api/lernen/aufgaben/import", { aufgaben: basis }, admin)).body.unveraendert, 2);

    // Lea lädt eigene Aufgaben hoch und darf sie später neu hochladen, aber nicht die des Admins
    const leas = [{ id: "lea.s1", type: "open", lf: "lf1", topic: "Rigging", kontext: "Szenario: Traverse 8 m", q: "Welche Last?", a: "250 kg", autor: "Lea", agent: "ChatGPT" }];
    assert.equal((await u.post("/api/lernen/aufgaben/import", { aufgaben: leas }, lea)).body.neu, 1);
    const zweite = await u.post("/api/lernen/aufgaben/import", { aufgaben: [{ ...leas[0], a: "260 kg" }, { ...basis[0], a: "falsch" }] }, lea);
    assert.equal(zweite.body.aktualisiert, 1);
    assert.deepEqual(zweite.body.fremd, ["b001"]);
    assert.equal((await u.post("/api/lernen/aufgaben/b001", { aufgabe: { a: "x" } }, lea, "PUT")).status, 403);
    assert.equal((await u.req("/api/lernen/aufgaben/lea.s1", { method: "DELETE", token: ben })).status, 403);

    const vorher = (await u.req("/api/lernen/stand", { token: lea })).body.aufgaben;
    const kor = await u.post("/api/lernen/aufgaben/b001", { aufgabe: { a: "U = R · I" }, notiz: "Formel vollständig" }, admin, "PUT");
    assert.equal(kor.body.version, 2);
    assert.equal(kor.body.erkl, "Ohmsches Gesetz");
    assert.deepEqual(kor.body.ergebnis, { wert: 7.25, einheit: "A" });
    // Tippfehler ohne Zurücksetzen: Version bleibt
    assert.equal((await u.post("/api/lernen/aufgaben/b001", { aufgabe: { erkl: "Ohmsches Gesetz." }, zuruecksetzen: false }, admin, "PUT")).body.version, 2);
    // Nur die Grafik geändert: keine Korrektur, Version bleibt, auch beim Import
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><text>{{U}} V</text></svg>';
    const g = await u.post("/api/lernen/aufgaben/b001", { aufgabe: { bild: svg } }, admin, "PUT");
    assert.equal(g.body.version, 2);
    assert.equal(g.body.bild, svg);
    const gi = await u.post("/api/lernen/aufgaben/import", { aufgaben: [{ ...basis[0], a: "U = R · I", erkl: "Ohmsches Gesetz.", bild: svg.replace("V", "Volt") }] }, admin);
    assert.equal(gi.body.grafik, 1);
    // Dynamische Felder werden gespeichert und zählen als Inhalt
    const d = await u.post("/api/lernen/aufgaben/b001", { aufgabe: { variablen: { U: { werte: [12, 24] } }, berechnet: { I: { formel: "U / 4" } } } }, admin, "PUT");
    assert.equal(d.body.version, 3);
    assert.deepEqual(d.body.variablen, { U: { werte: [12, 24] } });

    const neu = await u.post("/api/lernen/aufgaben", { aufgabe: { type: "card", lf: "lf1", topic: "Rigging", q: "WLL?", a: "Working Load Limit" } }, ben);
    assert.equal(neu.status, 201);
    await u.req("/api/lernen/aufgaben/m001", { method: "DELETE", token: admin });

    const liste = (await u.req("/api/lernen/aufgaben", { token: lea })).body;
    assert.ok(liste.stand > vorher);
    assert.equal(liste.aufgaben.length, 4);
    assert.equal(liste.aufgaben.find((a) => a.id === "m001").verborgen, true);
    const s1 = liste.aufgaben.find((a) => a.id === "lea.s1");
    assert.deepEqual([s1.a, s1.version, s1.autor, s1.agent, s1.kontext], ["260 kg", 2, "Lea", "ChatGPT", "Szenario: Traverse 8 m"]);
    assert.deepEqual(liste.korrekturen.map((k) => [k.id, k.version, k.notiz]), [["lea.s1", 2, "Neue Fassung aus Import-Datei"], ["b001", 2, "Formel vollständig"], ["b001", 3, ""]]);

    assert.equal((await u.post("/api/lernen/aufgaben", { aufgabe: { type: "mc", q: "x", a: "y", options: ["y"] } }, admin)).status, 400);
    await u.neustart();
    assert.equal((await u.req("/api/lernen/aufgaben", { token: lea })).body.aufgaben.find((a) => a.id === "b001").version, 3);
  } finally { await u.ende(); }
});

test("Lernstand ist je Konto getrennt und übersteht Neustart; Meldungen gehen an Admins", async () => {
  const u = await umgebung();
  try {
    const admin = await u.anmelden("Momo", "geheim-123");
    await u.post("/api/lernen/konten", { name: "Lea", passwort: "lernen-123" }, admin);
    const lea = await u.anmelden("Lea", "lernen-123");

    const r = await u.post("/api/lernen/fortschritt", { aenderungen: [{ liste: "state", id: "b001", wert: { reps: 1, due: "2027-01-01" } }, { liste: "days", id: "2026-12-19", wert: { n: 5 } }], settings: { examDay: "2027-05-11" } }, lea);
    assert.equal(r.body.rev, 1);
    await u.post("/api/lernen/fortschritt", { aenderungen: [{ liste: "days", id: "2026-12-19", wert: null }] }, lea);
    assert.equal((await u.post("/api/lernen/fortschritt", { aenderungen: [{ liste: "fremd", id: "x", wert: {} }] }, lea)).status, 400);

    await u.neustart();
    const f = (await u.req("/api/lernen/fortschritt", { token: lea })).body;
    assert.equal(f.rev, 2);
    assert.deepEqual(f.lists.state.b001, { reps: 1, due: "2027-01-01", id: "b001" });
    assert.deepEqual(f.lists.days, {});
    assert.equal(f.settings.examDay, "2027-05-11");
    assert.deepEqual((await u.req("/api/lernen/fortschritt", { token: admin })).body.lists.state, {});

    await u.post("/api/lernen/aufgaben/import", { aufgaben: [{ id: "b001", type: "card", lf: "lf8", topic: "Ohm", q: "U = ?", a: "R · I" }] }, admin);
    assert.equal((await u.post("/api/lernen/meldungen", { aufgabe: "b001", q: "U = ?", text: "Einheit fehlt", vorschlag: { q: "U = ? (in V)", a: "U = R · I", unbekannt: 1 } }, lea)).status, 201);
    assert.deepEqual((await u.req("/api/lernen/meldungen", { token: lea })).body, []);
    const m = (await u.req("/api/lernen/meldungen", { token: admin })).body;
    assert.equal(m[0].von, "Lea");
    assert.deepEqual(m[0].vorschlag, { q: "U = ? (in V)", a: "U = R · I" });
    assert.equal(m[0].version, 1);
    assert.equal((await u.post(`/api/lernen/meldungen/${m[0].id}`, { erledigt: true }, lea, "PUT")).status, 403);
    assert.equal((await u.post(`/api/lernen/meldungen/${m[0].id}`, { erledigt: true }, admin, "PUT")).body.erledigt, true);
  } finally { await u.ende(); }
});

test("Sterne: je Person eine Bewertung, Durchschnitt an der Aufgabe, zurücknehmen", async () => {
  const u = await umgebung();
  try {
    const admin = await u.anmelden("Momo", "geheim-123");
    await u.post("/api/lernen/konten", { name: "Lea", passwort: "lernen-123" }, admin);
    const lea = await u.anmelden("Lea", "lernen-123");
    await u.post("/api/lernen/aufgaben/import", { aufgaben: [{ id: "b001", type: "card", lf: "lf8", topic: "Ohm", q: "U = ?", a: "R · I" }] }, admin);
    await u.post("/api/lernen/aufgaben/b001/bewertung", { sterne: 5 }, admin);
    await u.post("/api/lernen/aufgaben/b001/bewertung", { sterne: 2 }, lea);
    const r = await u.post("/api/lernen/aufgaben/b001/bewertung", { sterne: 4 }, lea);
    assert.deepEqual([r.body.sterne, r.body.bewertungen], [4.5, 2]);
    assert.equal((await u.post("/api/lernen/aufgaben/b001/bewertung", { sterne: 6 }, lea)).status, 400);
    assert.deepEqual((await u.req("/api/lernen/aufgaben", { token: lea })).body.meineSterne, { b001: 4 });
    await u.post("/api/lernen/aufgaben/b001/bewertung", { sterne: 0 }, lea);
    await u.neustart();
    const l = (await u.req("/api/lernen/aufgaben", { token: lea })).body;
    assert.deepEqual([l.aufgaben[0].sterne, l.aufgaben[0].bewertungen, l.meineSterne], [5, 1, {}]);
  } finally { await u.ende(); }
});

test("Web-App: Admin lädt sie hoch, /lernen liefert sie ohne Anmeldung aus", async () => {
  const u = await umgebung({}, { authToken: "lan-token" });
  try {
    assert.equal((await u.req("/lernen")).status, 404);
    const t = await u.anmelden("Momo", "geheim-123");
    assert.equal((await u.post("/api/lernen/app", { html: "kein html" }, t, "PUT")).status, 400);
    assert.equal((await u.post("/api/lernen/app", { html: "<!DOCTYPE html><title>Prüfungsplaner</title>" }, t, "PUT")).status, 200);
    const r = await u.req("/lernen");
    assert.equal(r.status, 200);
    assert.match(r.body, /Prüfungsplaner/);
  } finally { await u.ende(); }
});

test("Inhalte: Moodle-Links und Nachschlagewerk lesen alle, schreiben nur Admins", async () => {
  const u = await umgebung({}, { authToken: "lan-token" });
  try {
    const admin = await u.anmelden("Momo", "geheim-123");
    await u.post("/api/lernen/konten", { name: "Lea", passwort: "lernen-123" }, admin);
    const lea = await u.anmelden("Lea", "lernen-123");
    assert.equal((await u.req("/api/lernen/inhalte/moodle")).status, 401);
    assert.deepEqual((await u.req("/api/lernen/inhalte/moodle", { token: lea })).body.inhalt, null);
    assert.equal((await u.req("/api/lernen/inhalte/geheim", { token: lea })).status, 404);
    const inhalt = { faecher: { licht: [{ titel: "Beleuchtungstechnik", url: "https://example.org/kurs" }] } };
    assert.equal((await u.post("/api/lernen/inhalte/moodle", { inhalt }, lea, "PUT")).status, 403);
    assert.equal((await u.post("/api/lernen/inhalte/moodle", { inhalt: [1] }, admin, "PUT")).status, 400);
    assert.equal((await u.post("/api/lernen/inhalte/moodle", { inhalt }, admin, "PUT")).status, 200);
    await u.neustart();
    const t = await u.anmelden("Lea", "lernen-123");
    const r = await u.req("/api/lernen/inhalte/moodle", { token: t });
    assert.deepEqual(r.body.inhalt, inhalt);
    assert.equal(r.body.von, "Momo");
  } finally { await u.ende(); }
});

test("Beschriften und Lösungsgrafik: Felder werden geprüft, Lösungsgrafik zählt nicht als Korrektur", async () => {
  const u = await umgebung();
  try {
    const admin = await u.anmelden("Momo", "geheim-123");
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10"/></svg>';
    const b = { id: "x.momo.sw", type: "beschriften", lf: "lf5", topic: "Scheinwerfer", q: "Beschrifte", a: "1: Linse · 2: Lampe", bild: svg, felder: [{ x: 10, y: 20, a: "Linse" }, { x: 50, y: 50, a: "Lampe" }], options: ["Reflektor"] };
    const kaputt = { ...b, id: "x.momo.kaputt", felder: [{ x: 120, y: 0, a: "Linse" }, { x: 1, y: 1, a: "Lampe" }] };
    const imp = await u.post("/api/lernen/aufgaben/import", { aufgaben: [b, kaputt] }, admin);
    assert.equal(imp.body.neu, 1);
    assert.deepEqual(imp.body.fehlerhaft, ["x.momo.kaputt"]);
    const t = (await u.req("/api/lernen/aufgaben", { token: admin })).body.aufgaben.find((x) => x.id === "x.momo.sw");
    assert.deepEqual(t.options, ["Linse", "Lampe", "Reflektor"]);
    const g = await u.post("/api/lernen/aufgaben/x.momo.sw", { aufgabe: { bildLoesung: svg.replace("10", "20") } }, admin, "PUT");
    assert.equal(g.body.version, 1);
    assert.match(g.body.bildLoesung, /20/);
  } finally { await u.ende(); }
});

test("Kalibrierung: anonym je Aufgabe, Schwierigkeit und Zielzeit ab 5 Antworten, Korrektur setzt zurück", async () => {
  const u = await umgebung();
  try {
    const admin = await u.anmelden("Momo", "geheim-123");
    await u.post("/api/lernen/aufgaben/import", { aufgaben: [
      { id: "k1", type: "card", lf: "lf7", topic: "Kräfte und Hebel", q: "M = ?", a: "F · a", niveau: 3, varianten: [{ q: "Wie rechnet man das Moment?" }], rechenweg: "hebel", lexikon: ["drehmoment", "drehmoment", 7] },
      { id: "k2", type: "card", lf: "lf7", topic: "Kräfte und Hebel", q: "Einheit?", a: "Nm", rechenweg: "<b>", lexikon: "x" },
    ] }, admin);
    const leicht = Array.from({ length: 6 }, () => ({ aufgabe: "k2", q: 1, sek: 8, elo: 1000, start: 900 }));
    const schwer = Array.from({ length: 6 }, (_, i) => ({ aufgabe: "k1", q: i ? 0 : 0.85, sek: 40, elo: 1000, start: 1100 }));
    const r = await u.post("/api/lernen/kalibrierung", { antworten: [...leicht, ...schwer, { aufgabe: "gibtsnicht", q: 1, elo: 1000 }, { aufgabe: "k1", q: 7, elo: 1000 }] }, admin);
    assert.deepEqual(r.body, { ok: true, uebernommen: 12 });
    const a = Object.fromEntries((await u.req("/api/lernen/aufgaben", { token: admin })).body.aufgaben.map((x) => [x.id, x]));
    assert.ok(a.k2.schwierigkeit < 900 && a.k1.schwierigkeit > 1100, `${a.k2.schwierigkeit} / ${a.k1.schwierigkeit}`);
    assert.equal(a.k2.zielzeit, 8);
    assert.equal(a.k2.antworten, 6);
    assert.equal(a.k1.niveau, 3);
    assert.equal(a.k1.varianten[0].q, "Wie rechnet man das Moment?");
    assert.equal(a.k1.rechenweg, "hebel");
    assert.deepEqual(a.k1.lexikon, ["drehmoment"]);
    assert.equal(a.k2.rechenweg, undefined);
    assert.equal(a.k2.lexikon, undefined);
    assert.equal((await u.post("/api/lernen/kalibrierung", { antworten: "x" }, admin)).status, 400);
    assert.equal((await u.post("/api/lernen/kalibrierung", { antworten: [] })).status, 401);
    // Datei enthält keine Konten
    await new Promise((ok) => setTimeout(ok, 2200));
    const roh = fs.readFileSync(path.join(u.dataDir, "lernen", "kalibrierung.json"), "utf8");
    assert.ok(!roh.includes("Momo") && !/"k[0-9a-f]{12}"/.test(roh));
    // Inhaltliche Korrektur: Messung beginnt neu
    await u.post("/api/lernen/aufgaben/k2", { aufgabe: { a: "Newtonmeter (Nm)" } }, admin, "PUT");
    const b = (await u.req("/api/lernen/aufgaben", { token: admin })).body.aufgaben.find((x) => x.id === "k2");
    assert.equal(b.schwierigkeit, undefined);
  } finally { await u.ende(); }
});

test("Web-App offline: Service Worker, Manifest und Antje-Symbole ohne Anmeldung", async () => {
  const u = await umgebung({}, { authToken: "lan-token" });
  try {
    const port = (await u.req("/lernen/manifest.webmanifest")).status;
    assert.equal(port, 200);
    const m = (await u.req("/lernen/manifest.webmanifest")).body;
    assert.equal(m.start_url, "/lernen");
    assert.equal(m.display, "standalone");
    assert.ok(m.icons.length >= 2);
    const sw = await u.req("/lernen/sw.js");
    assert.equal(sw.status, 200);
    assert.match(sw.body, /addEventListener\("fetch"/);
    assert.equal((await u.req("/lernen/icon-192.png")).status, 200);
    assert.equal((await u.req("/lernen/gibtsnicht.js")).status, 401);
  } finally {
    await u.ende();
  }
});

test("Sicherung: Admin führt alles auf einem anderen Server zusammen, Konten werden zugeordnet", async () => {
  const a = await umgebung();
  const b = await umgebung({ adminName: "Neu", adminPasswort: "anderes-123" });
  try {
    const admin = await a.anmelden("Momo", "geheim-123");
    await a.post("/api/lernen/konten", { name: "Lea", passwort: "lernen-123" }, admin);
    await a.post("/api/lernen/konten", { name: "Tom", passwort: "tomtom-123" }, admin);
    const lea = await a.anmelden("Lea", "lernen-123");
    const tom = await a.anmelden("Tom", "tomtom-123");
    await a.post("/api/lernen/aufgaben/import", { aufgaben: [{ id: "u1", type: "card", q: "Frage?", a: "Antwort" }] }, lea);
    await a.post("/api/lernen/aufgaben/u1/bewertung", { sterne: 4 }, lea);
    await a.post("/api/lernen/fortschritt", { aenderungen: [{ liste: "state", id: "u1", wert: { box: 3, last: "2026-12-20T10:00:00Z" } }, { liste: "days", id: "2026-12-20", wert: { n: 5, ok: 4 } }] }, lea);
    await a.post("/api/lernen/fortschritt", { aenderungen: [{ liste: "cards", id: "c1", wert: { q: "Toms Karte" } }] }, tom);
    await a.post("/api/lernen/meldungen", { aufgabe: "u1", text: "Tippfehler" }, lea);
    await a.post("/api/lernen/inhalte/moodle", { inhalt: { kurse: [1] } }, admin, "PUT");

    // Nur Admins
    assert.equal((await a.req("/api/lernen/sicherung", { token: lea })).status, 403);
    const s = (await a.req("/api/lernen/sicherung", { token: admin })).body;
    assert.equal(s.format, "pruefungsplaner-sicherung");
    assert.equal(s.konten.length, 3);
    assert.equal(s.tokens, undefined);

    // Ziel hat schon eigene Konten: „lea“ (anderes Passwort, eigener Lernstand) und Max
    const neu = await b.anmelden("Neu", "anderes-123");
    const leaB = (await b.post("/api/lernen/konten", { name: "lea", passwort: "anders-456" }, neu)).body;
    const max = (await b.post("/api/lernen/konten", { name: "Max", passwort: "maxmax-123" }, neu)).body;
    const leaBTok = await b.anmelden("lea", "anders-456");
    await b.post("/api/lernen/fortschritt", { aenderungen: [{ liste: "state", id: "u1", wert: { box: 1, last: "2026-12-01T10:00:00Z" } }, { liste: "state", id: "x9", wert: { box: 2 } }, { liste: "days", id: "2026-12-20", wert: { n: 2, ok: 7 } }] }, leaBTok);

    assert.equal((await b.post("/api/lernen/sicherung/pruefen", { sicherung: { format: "etwas" } }, neu)).status, 400);
    assert.equal((await b.post("/api/lernen/sicherung/pruefen", { sicherung: s }, leaBTok)).status, 403);
    const p = (await b.post("/api/lernen/sicherung/pruefen", { sicherung: s }, neu)).body;
    const q = Object.fromEntries(p.konten.map((x) => [x.name, x]));
    assert.equal(q.Lea.vorschlag, leaB.id); // gleicher Name, Groß/klein egal
    assert.equal(q.Momo.vorschlag, "neu");
    assert.equal(p.hier.length, 3);
    assert.deepEqual(p.bericht.konten, { neu: 2, zusammengefuehrt: 1, ausgelassen: 0 });
    // Der Check schreibt nichts
    assert.equal((await b.req("/api/lernen/konten", { token: neu })).body.length, 3);

    // Name schon vergeben → nicht neu anlegen
    assert.equal((await b.post("/api/lernen/sicherung", { sicherung: s, zuordnung: { [q.Lea.id]: "neu" } }, neu)).status, 409);
    assert.equal((await b.post("/api/lernen/sicherung", { sicherung: s, zuordnung: { [q.Lea.id]: "gibtsnicht" } }, neu)).status, 400);

    // Tom gehört von Hand zu Max
    const r = await b.post("/api/lernen/sicherung", { sicherung: s, zuordnung: { [q.Tom.id]: max.id } }, neu);
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.konten, { neu: 1, zusammengefuehrt: 2, ausgelassen: 0 });
    assert.equal(r.body.aufgaben.neu, 1);
    assert.deepEqual(r.body.inhalte, ["moodle"]);
    assert.ok(fs.existsSync(path.join(b.dataDir, "lernen", r.body.alterStand, "konten.json")));

    // Konten und Anmeldungen hier bleiben, Momo kommt mit altem Passwort dazu
    assert.equal((await b.req("/api/lernen/ich", { token: neu })).status, 200);
    assert.equal((await b.req("/api/lernen/ich", { token: leaBTok })).status, 200);
    assert.equal((await b.post("/api/lernen/anmelden", { name: "Lea", passwort: "lernen-123" })).status, 401);
    const momo = await b.anmelden("Momo", "geheim-123");
    assert.ok(momo);
    assert.equal((await b.req("/api/lernen/konten", { token: neu })).body.length, 4);

    // Lernstand zusammengeführt: zuletzt geübte Fassung gewinnt, eigene Einträge bleiben, Tageszähler das Maximum
    const f = (await b.req("/api/lernen/fortschritt", { token: leaBTok })).body;
    assert.equal(f.lists.state.u1.box, 3);
    assert.equal(f.lists.state.x9.box, 2);
    assert.deepEqual([f.lists.days["2026-12-20"].n, f.lists.days["2026-12-20"].ok], [5, 7]);
    const maxTok = await b.anmelden("Max", "maxmax-123");
    assert.equal((await b.req("/api/lernen/fortschritt", { token: maxTok })).body.lists.cards.c1.q, "Toms Karte");

    // Aufgabe gehört jetzt der zugeordneten lea: sie darf sie ändern, Sterne sind ihre
    const auf = (await b.req("/api/lernen/aufgaben", { token: leaBTok })).body;
    assert.equal(auf.aufgaben[0].sterne, 4);
    assert.deepEqual(auf.meineSterne, { u1: 4 });
    assert.equal((await b.post("/api/lernen/aufgaben/u1", { aufgabe: { a: "Neue Antwort" } }, leaBTok, "PUT")).status, 200);
    assert.equal((await b.req("/api/lernen/meldungen", { token: neu })).body.length, 1);
    assert.deepEqual((await b.req("/api/lernen/inhalte/moodle", { token: maxTok })).body.inhalt, { kurse: [1] });

    // Nochmal einspielen verdoppelt nichts; die hier korrigierte Aufgabe (höhere Version) bleibt
    const r2 = (await b.post("/api/lernen/sicherung", { sicherung: s, zuordnung: { [q.Tom.id]: max.id, [q.Momo.id]: "aus" } }, neu)).body;
    assert.deepEqual(r2.konten, { neu: 0, zusammengefuehrt: 2, ausgelassen: 1 });
    assert.deepEqual(r2.aufgaben, { neu: 0, aktualisiert: 0, vorhanden: 1 });
    assert.equal(r2.meldungen, 0);
    assert.equal((await b.req("/api/lernen/konten", { token: neu })).body.length, 4);
    assert.equal((await b.req("/api/lernen/meldungen", { token: neu })).body.length, 1);

    // Übersteht einen Neustart
    await b.neustart();
    assert.equal((await b.req("/api/lernen/fortschritt", { token: leaBTok })).body.lists.state.u1.box, 3);
    assert.equal((await b.req("/api/lernen/aufgaben", { token: leaBTok })).body.aufgaben[0].a, "Neue Antwort");
  } finally { await a.ende(); await b.ende(); }
});

test("Teil-Sicherung ohne Passwörter (alter Server): neue Konten brauchen ein Start-Passwort", async () => {
  const b = await umgebung({ adminName: "Neu", adminPasswort: "anderes-123" });
  try {
    const neu = await b.anmelden("Neu", "anderes-123");
    const s = {
      format: "pruefungsplaner-sicherung", version: 1, teilweise: true, von: "Momo",
      konten: [{ id: "kalt1", name: "Momo", rolle: "admin" }, { id: "kalt2", name: "Lea", rolle: "lernen" }],
      aufgaben: { stand: 4, aufgaben: { u1: { id: "u1", type: "card", q: "F?", a: "A", version: 2, von: "Lea", vonId: "kalt2", sterne: 4.5, bewertungen: 2 } }, korrekturen: [] },
      meldungen: [], inhalte: {}, fortschritt: { kalt1: { rev: 3, settings: {}, lists: { state: { u1: { box: 2 } } } } },
    };
    const p = (await b.post("/api/lernen/sicherung/pruefen", { sicherung: s }, neu)).body;
    assert.deepEqual(p.konten.map((k) => k.passwort), [false, false]);
    assert.deepEqual(p.bericht.ohnePasswort, ["Momo", "Lea"]);
    // Ohne Start-Passwort lässt sich kein Konto neu anlegen
    assert.equal((await b.post("/api/lernen/sicherung", { sicherung: s }, neu)).status, 400);
    assert.equal((await b.post("/api/lernen/sicherung", { sicherung: s, zuordnung: { kalt1: { passwort: "kurz" }, kalt2: "aus" } }, neu)).status, 400);
    const r = await b.post("/api/lernen/sicherung", { sicherung: s, zuordnung: { kalt1: { passwort: "start-momo-1" }, kalt2: { passwort: "start-lea-1" } } }, neu);
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.konten, { neu: 2, zusammengefuehrt: 0, ausgelassen: 0 });
    const momo = await b.anmelden("Momo", "start-momo-1");
    assert.equal((await b.req("/api/lernen/ich", { token: momo })).body.konto.rolle, "admin");
    assert.equal((await b.req("/api/lernen/fortschritt", { token: momo })).body.lists.state.u1.box, 2);
    const lea = await b.anmelden("Lea", "start-lea-1");
    const a = (await b.req("/api/lernen/aufgaben", { token: lea })).body.aufgaben[0];
    assert.equal(a.version, 2);
    assert.equal(a.sterne, undefined); // Durchschnitt vom alten Server ist keine Bewertung
    assert.equal((await b.post("/api/lernen/aufgaben/u1", { aufgabe: { a: "B" } }, lea, "PUT")).status, 200);
  } finally { await b.ende(); }
});

test("Zusammenführen: XP und Flamme gehen nicht verloren, wenn das Ziel schon Einstellungen hat", async () => {
  const b = await umgebung({ adminName: "Neu", adminPasswort: "anderes-123" });
  try {
    const neu = await b.anmelden("Neu", "anderes-123");
    const ich = (await b.req("/api/lernen/ich", { token: neu })).body.konto;
    await b.post("/api/lernen/fortschritt", { aenderungen: [], settings: { haftung: true, gamification: { xp: 20, streak: 1, lastStreakDate: "2026-12-21", xpTage: { "2026-12-21": 20 } } } }, neu);
    const s = {
      format: "pruefungsplaner-sicherung", version: 1, konten: [{ id: "kalt", name: "Momo", rolle: "admin" }], aufgaben: {},
      fortschritt: { kalt: { rev: 9, settings: { examDay: "2027-05-01", gamification: { xp: 4000, streak: 9, lastStreakDate: "2026-12-20", bestCombo: 12, xpTage: { "2026-12-20": 70 } } }, lists: {} } },
    };
    assert.equal((await b.post("/api/lernen/sicherung", { sicherung: s, zuordnung: { kalt: ich.id } }, neu)).status, 200);
    const st = (await b.req("/api/lernen/fortschritt", { token: neu })).body.settings;
    assert.equal(st.haftung, true);
    assert.equal(st.examDay, "2027-05-01");
    assert.deepEqual([st.gamification.xp, st.gamification.streak, st.gamification.lastStreakDate, st.gamification.bestCombo], [4020, 10, "2026-12-21", 12]);
  } finally { await b.ende(); }
});
