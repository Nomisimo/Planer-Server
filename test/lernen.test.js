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
  // Einreichen und gleich freigeben (Admin). Liefert die Antwort aufs Einreichen und danach die Aufgabe.
  const frei = async (p, body, token, method = "POST", opts = {}) => {
    const e = await post(p, body, token, method);
    const id = e.body.meldung === undefined ? e.body.id : e.body.meldung;
    if (e.status === 202 && id) assert.equal((await post(`/api/lernen/meldungen/${id}/freigeben`, opts, token)).status, 200);
    return e;
  };
  const aufgabe = async (id, token) => (await req("/api/lernen/aufgaben", { token })).body.aufgaben.find((a) => a.id === id);
  return { req, post, frei, aufgabe, anmelden, neustart, dataDir, ende: () => srv.stop() };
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

const BASIS = [
  { id: "b001", type: "card", lf: "lf8", topic: "Ohm", q: "U = ?", a: "R · I", erkl: "Ohmsches Gesetz", autor: "Grundbestand", agent: "Claude", calc: true, ergebnis: { wert: 7.25, einheit: "A" } },
  { id: "m001", type: "mc", lf: "lf8", topic: "Ohm", q: "Einheit von R?", a: "Ohm", options: ["Ohm", "Volt", "Watt"] },
];

test("Aufgaben ändern nur Admins, und erst die Freigabe macht eine Änderung gültig", async () => {
  const u = await umgebung();
  try {
    const admin = await u.anmelden("Momo", "geheim-123");
    await u.post("/api/lernen/konten", { name: "Lea", passwort: "lernen-123" }, admin);
    const lea = await u.anmelden("Lea", "lernen-123");

    // Import: ein Eintrag im Pool, noch keine Aufgabe
    const imp = await u.post("/api/lernen/aufgaben/import", { aufgaben: [...BASIS, { id: "kaputt", type: "card", q: "ohne Lösung" }] }, admin);
    assert.equal(imp.status, 202);
    const { meldung, ...zahlen } = imp.body;
    assert.deepEqual(zahlen, { neu: 2, aktualisiert: 0, grafik: 0, unveraendert: 0, fremd: [], fehlerhaft: ["kaputt"] });
    assert.equal((await u.req("/api/lernen/aufgaben", { token: admin })).body.aufgaben.length, 0);
    assert.equal((await u.req("/api/lernen/stand", { token: admin })).body.offen, 1);
    assert.equal((await u.req("/api/lernen/stand", { token: lea })).body.offen, undefined);
    const paket = (await u.req(`/api/lernen/meldungen/${meldung}`, { token: admin })).body;
    assert.deepEqual(paket.aufgaben.map((x) => [x.id, x.art, x.konflikt]), [["b001", "neu", false], ["m001", "neu", false]]);
    await u.neustart(); // der Pool übersteht einen Neustart
    assert.equal((await u.post(`/api/lernen/meldungen/${meldung}/freigeben`, {}, lea)).status, 403);
    assert.deepEqual((await u.post(`/api/lernen/meldungen/${meldung}/freigeben`, {}, admin)).body.neu, 2);
    assert.equal((await u.post(`/api/lernen/meldungen/${meldung}/freigeben`, {}, admin)).status, 409);
    assert.equal((await u.post("/api/lernen/aufgaben/import", { aufgaben: BASIS }, admin)).body.meldung, null);

    // Lernkonten: nichts hochladen, ändern, verbergen oder nachsehen
    for (const [p, b, m] of [
      ["aufgaben/import", { aufgaben: BASIS }, "POST"], ["aufgaben", { aufgabe: BASIS[0] }, "POST"], ["aufgaben/b001", { aufgabe: { a: "x" } }, "PUT"], ["aufgaben/b001", {}, "DELETE"],
      ["aufgaben/b001/wiederherstellen", {}, "POST"], ["lexikon", { eintrag: { id: "x", titel: "X", text: "x" } }, "POST"], ["inhalte/moodle", { inhalt: {} }, "PUT"],
    ]) assert.equal((await u.post(`/api/lernen/${p}`, b, lea, m)).status, 403, `${m} ${p}`);
    assert.equal((await u.req("/api/lernen/verlauf", { token: lea })).status, 403);
    assert.equal((await u.req("/api/lernen/verlauf/aufgabe/b001", { token: lea })).status, 403);

    // Auch die Änderung eines Admins wartet auf die Freigabe
    const vorher = (await u.req("/api/lernen/stand", { token: lea })).body.aufgaben;
    const e = await u.post("/api/lernen/aufgaben/b001", { aufgabe: { a: "U = R · I" }, notiz: "Formel vollständig" }, admin, "PUT");
    assert.equal(e.status, 202);
    assert.deepEqual([e.body.aenderung, e.body.basis], [{ a: "U = R · I" }, { a: "R · I" }]);
    assert.equal((await u.aufgabe("b001", lea)).a, "R · I");
    assert.equal((await u.post(`/api/lernen/meldungen/${e.body.id}/freigeben`, {}, admin)).status, 200);
    const b = await u.aufgabe("b001", lea);
    assert.deepEqual([b.a, b.version, b.erkl, b.ergebnis], ["U = R · I", 2, "Ohmsches Gesetz", { wert: 7.25, einheit: "A" }]);
    assert.ok((await u.req("/api/lernen/stand", { token: lea })).body.aufgaben > vorher);
    assert.equal((await u.post("/api/lernen/aufgaben/b001", { aufgabe: { a: "U = R · I" } }, admin, "PUT")).status, 400); // nichts geändert

    // Tippfehler ohne Zurücksetzen, nur die Grafik (auch per Import): Version bleibt
    await u.frei("/api/lernen/aufgaben/b001", { aufgabe: { erkl: "Ohmsches Gesetz." }, zuruecksetzen: false }, admin, "PUT");
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><text>{{U}} V</text></svg>';
    await u.frei("/api/lernen/aufgaben/b001", { aufgabe: { bild: svg } }, admin, "PUT");
    assert.deepEqual([(await u.aufgabe("b001", lea)).version, (await u.aufgabe("b001", lea)).bild], [2, svg]);
    const gi = await u.frei("/api/lernen/aufgaben/import", { aufgaben: [{ ...BASIS[0], a: "U = R · I", erkl: "Ohmsches Gesetz.", bild: svg.replace("V", "Volt") }] }, admin);
    assert.equal(gi.body.grafik, 1);
    assert.equal((await u.aufgabe("b001", lea)).version, 2);
    // Eine korrigierte Quelle setzt niemanden zurück
    await u.frei("/api/lernen/aufgaben/b001", { aufgabe: { quelle: "DIN VDE 0100 – https://example.org/a.pdf" } }, admin, "PUT");
    assert.equal((await u.aufgabe("b001", lea)).version, 2);
    // Dynamische Felder zählen als Inhalt
    await u.frei("/api/lernen/aufgaben/b001", { aufgabe: { variablen: { U: { werte: [12, 24] } }, berechnet: { I: { formel: "U / 4" } } } }, admin, "PUT");
    assert.deepEqual([(await u.aufgabe("b001", lea)).version, (await u.aufgabe("b001", lea)).variablen], [3, { U: { werte: [12, 24] } }]);

    // Neue Aufgabe, verbergen und wieder zeigen
    const neu = await u.frei("/api/lernen/aufgaben", { aufgabe: { type: "card", lf: "lf1", topic: "Rigging", q: "WLL?", a: "Working Load Limit" } }, admin);
    assert.equal((await u.aufgabe(neu.body.aufgabe, lea)).von, "Momo");
    await u.frei("/api/lernen/aufgaben/m001", {}, admin, "DELETE");
    assert.equal((await u.aufgabe("m001", lea)).verborgen, true);
    await u.frei("/api/lernen/aufgaben/m001/wiederherstellen", {}, admin);
    assert.equal((await u.aufgabe("m001", lea)).verborgen, undefined);
    assert.equal((await u.post("/api/lernen/aufgaben", { aufgabe: { type: "mc", q: "x", a: "y", options: ["y"] } }, admin)).status, 400);

    // Ablehnen ändert nichts
    const weg = await u.post("/api/lernen/aufgaben/b001", { aufgabe: { a: "falsch" } }, admin, "PUT");
    assert.equal((await u.post(`/api/lernen/meldungen/${weg.body.id}/ablehnen`, { grund: "stimmt nicht" }, admin)).body.status, "abgelehnt");
    assert.equal((await u.aufgabe("b001", lea)).a, "U = R · I");

    const liste = (await u.req("/api/lernen/aufgaben", { token: lea })).body;
    assert.deepEqual(liste.korrekturen.map((k) => [k.id, k.version, k.notiz, k.von]), [["b001", 2, "Formel vollständig", "Momo"], ["b001", 3, "", "Momo"]]);

    // Verlauf: neueste zuerst, mit altem und neuem Wert, auch nach Neustart
    await u.neustart();
    const v = (await u.req("/api/lernen/verlauf/aufgabe/b001", { token: admin })).body;
    assert.deepEqual(v.map((x) => [x.art, x.version, Object.keys(x.felder || {})]), [
      ["aendern", 3, ["variablen", "berechnet"]], ["aendern", 2, ["quelle"]], ["aendern", 2, ["bild"]], ["aendern", 2, ["bild"]], ["aendern", 2, ["erkl"]], ["aendern", 2, ["a"]], ["neu", 1, []],
    ]);
    assert.deepEqual([v[5].felder.a, v[5].von, v[5].freigabe, v[5].notiz], [{ alt: "R · I", neu: "U = R · I" }, "Momo", "Momo", "Formel vollständig"]);
    const alle = (await u.req("/api/lernen/verlauf", { token: admin })).body;
    assert.equal(alle.length, 11);
    assert.deepEqual([alle[0].art, alle[0].ziel], ["zeigen", "aufgabe:m001"]);
    assert.equal((await u.aufgabe("b001", lea)).version, 3);
  } finally { await u.ende(); }
});

test("Pool: Vorschläge von Lernenden anpassen und freigeben, überholte Änderungen warnen", async () => {
  const u = await umgebung();
  try {
    const admin = await u.anmelden("Momo", "geheim-123");
    for (const name of ["Lea", "Ben"]) await u.post("/api/lernen/konten", { name, passwort: "lernen-123" }, admin);
    const lea = await u.anmelden("Lea", "lernen-123");
    const ben = await u.anmelden("Ben", "lernen-123");
    await u.frei("/api/lernen/aufgaben/import", { aufgaben: BASIS }, admin);

    const m1 = (await u.post("/api/lernen/meldungen", { aufgabe: "m001", text: "Zeichen fehlt", vorschlag: { a: "Ohm (Ω)" } }, lea)).body;
    const m2 = (await u.post("/api/lernen/meldungen", { aufgabe: "m001", text: "Volt ist verwirrend", vorschlag: { a: "Ω" } }, ben)).body;
    const m3 = (await u.post("/api/lernen/meldungen", { aufgabe: "b001", text: "Einheit fehlt" }, ben)).body;
    assert.deepEqual(m1.aenderung, { a: "Ohm (Ω)", options: ["Ohm (Ω)", "Volt", "Watt"] });

    assert.equal((await u.post(`/api/lernen/meldungen/${m1.id}/freigeben`, {}, admin)).status, 200);
    let t = await u.aufgabe("m001", lea);
    assert.deepEqual([t.a, t.options[0], t.version, t.geaendertVon], ["Ohm (Ω)", "Ohm (Ω)", 2, "Lea"]);

    // Bens Vorschlag bezieht sich auf die alte Fassung
    assert.equal((await u.post(`/api/lernen/meldungen/${m2.id}/freigeben`, {}, admin)).status, 409);
    assert.equal((await u.post(`/api/lernen/meldungen/${m2.id}/freigeben`, { trotzdem: true, zuruecksetzen: false }, admin)).status, 200);
    t = await u.aufgabe("m001", lea);
    assert.deepEqual([t.a, t.version], ["Ω", 2]);

    // Hinweis ohne Vorschlag: nichts freizugeben, bis ein Admin ihn ausarbeitet. Es bleibt derselbe Eintrag.
    assert.equal((await u.post(`/api/lernen/meldungen/${m3.id}/freigeben`, {}, admin)).status, 400);
    assert.equal((await u.post("/api/lernen/aufgaben/m001", { aufgabe: { a: "x" }, meldung: m3.id }, admin, "PUT")).status, 400);
    const an = (await u.post("/api/lernen/aufgaben/b001", { aufgabe: { q: "U = ? (in V)" }, meldung: m3.id }, admin, "PUT")).body;
    assert.deepEqual([an.id, an.von, an.bearbeitet, an.text], [m3.id, "Ben", "Momo", "Einheit fehlt"]);
    assert.equal((await u.aufgabe("b001", lea)).q, "U = ?");
    await u.post(`/api/lernen/meldungen/${m3.id}/freigeben`, {}, admin);
    assert.equal((await u.aufgabe("b001", lea)).q, "U = ? (in V)");
    const v = (await u.req("/api/lernen/verlauf/aufgabe/b001", { token: admin })).body[0];
    assert.deepEqual([v.von, v.bearbeitet, v.freigabe, v.notiz], ["Ben", "Momo", "Momo", "Einheit fehlt"]);

    // Lernende sehen nur ihre eigenen Meldungen und was daraus wurde
    const bens = (await u.req("/api/lernen/meldungen", { token: ben })).body;
    assert.deepEqual(bens.map((x) => [x.id, x.status]), [[m2.id, "frei"], [m3.id, "frei"]]);
    assert.equal(bens[0].aenderung, undefined);

    // Paket: seit dem Hochladen geänderte Aufgaben bleiben draußen, außer man wählt sie aus
    const p = (await u.post("/api/lernen/aufgaben/import", { aufgaben: [{ ...BASIS[0], a: "neu 1" }, { ...BASIS[1], q: "R in?" }] }, admin)).body.meldung;
    await u.frei("/api/lernen/aufgaben/b001", { aufgabe: { a: "zwischendurch" } }, admin, "PUT");
    const d = (await u.req(`/api/lernen/meldungen/${p}`, { token: admin })).body.aufgaben;
    assert.deepEqual(d.map((x) => [x.id, x.konflikt]), [["b001", true], ["m001", false]]);
    assert.deepEqual(d[0].basis.a, "zwischendurch");
    const r = (await u.post(`/api/lernen/meldungen/${p}/freigeben`, {}, admin)).body;
    assert.deepEqual([r.aktualisiert, r.ausgelassen], [1, ["b001"]]);
    assert.equal((await u.aufgabe("b001", lea)).a, "zwischendurch");
    assert.equal(fs.readdirSync(path.join(u.dataDir, "lernen", "pool")).length, 0);
  } finally { await u.ende(); }
});

test("Import-Datei verbirgt viele Aufgaben auf einmal und zeigt sie wieder", async () => {
  const u = await umgebung();
  try {
    const admin = await u.anmelden("Momo", "geheim-123");
    const pfad = "/api/lernen/aufgaben/import";
    await u.frei(pfad, { aufgaben: [...BASIS, { id: "k3", type: "card", q: "Drei?", a: "3" }] }, admin);

    // Neue Aufgabe und zwei verborgene in einer Datei, eine id gibt es nicht
    const imp = (await u.post(pfad, { aufgaben: [{ id: "n1", type: "card", q: "Neu?", a: "ja" }], verbergen: ["b001", "m001", "b001", "gibtsnicht"] }, admin)).body;
    assert.deepEqual([imp.neu, imp.verbergen, imp.zeigen, imp.unbekannt], [1, 2, 0, ["gibtsnicht"]]);
    assert.ok(!(await u.aufgabe("b001", admin)).verborgen);
    await u.neustart();
    const p = (await u.req(`/api/lernen/meldungen/${imp.meldung}`, { token: admin })).body;
    assert.deepEqual([p.zahlen.verbergen, p.aufgaben.map((x) => [x.id, x.art])], [2, [["n1", "neu"], ["b001", "verbergen"], ["m001", "verbergen"]]]);
    const r = (await u.post(`/api/lernen/meldungen/${imp.meldung}/freigeben`, { auswahl: ["n1", "b001"] }, admin)).body;
    assert.deepEqual([r.neu, r.verbergen, r.ausgelassen], [1, 1, ["m001"]]);
    assert.deepEqual([(await u.aufgabe("b001", admin)).verborgen, (await u.aufgabe("b001", admin)).version, !!(await u.aufgabe("m001", admin)).verborgen], [true, 1, false]);
    assert.equal((await u.req("/api/lernen/verlauf/aufgabe/b001", { token: admin })).body[0].art, "verbergen");

    // Schon verborgen: nichts einzureichen. Wieder zeigen geht genauso, auch ohne „aufgaben“.
    assert.equal((await u.post(pfad, { aufgaben: [], verbergen: ["b001"] }, admin)).body.meldung, null);
    const z = (await u.frei(pfad, { zeigen: ["b001", "k3"] }, admin)).body;
    assert.equal(z.zeigen, 1);
    assert.ok(!(await u.aufgabe("b001", admin)).verborgen);

    for (const b of [{ verbergen: "b001" }, { verbergen: ["b001"], zeigen: 1 }, {}]) assert.equal((await u.post(pfad, b, admin)).status, 400);
  } finally { await u.ende(); }
});

test("Lexikon: Einträge einzeln ändern, ausblenden und entfernen, mit Freigabe und Verlauf", async () => {
  const u = await umgebung();
  try {
    const admin = await u.anmelden("Momo", "geheim-123");
    const eintraege = async () => ((await u.req("/api/lernen/inhalte/nachschlagewerk", { token: admin })).body.inhalt || { eintraege: [] }).eintraege;
    const stand = async () => (await u.req("/api/lernen/stand", { token: admin })).body.inhalte;
    const e = { id: "brandklassen", titel: "Brandklassen", fach: "planorg", stichworte: ["Brandklasse"], text: "A bis F", tabelle: { kopf: ["Klasse"], zeilen: [["A"]] }, unbekannt: 1 };
    const s0 = await stand();
    const p = await u.post("/api/lernen/lexikon", { eintrag: e, notiz: "neu gefasst" }, admin);
    assert.equal(p.status, 202);
    assert.deepEqual([await eintraege(), await stand()], [[], s0]);
    await u.post(`/api/lernen/meldungen/${p.body.id}/freigeben`, {}, admin);
    assert.deepEqual([(await eintraege())[0].text, (await eintraege())[0].unbekannt], ["A bis F", undefined]);
    assert.notEqual(await stand(), s0);

    // Zwei Änderungen am selben Eintrag: die zweite ist nach der ersten überholt
    const x = (await u.post("/api/lernen/lexikon", { eintrag: { ...e, text: "eins" } }, admin)).body;
    const y = (await u.post("/api/lernen/lexikon", { eintrag: { ...e, text: "zwei" } }, admin)).body;
    assert.equal((await u.post(`/api/lernen/meldungen/${x.id}/freigeben`, {}, admin)).status, 200);
    assert.equal((await u.post(`/api/lernen/meldungen/${y.id}/freigeben`, {}, admin)).status, 409);
    assert.equal((await u.post(`/api/lernen/meldungen/${y.id}/freigeben`, { trotzdem: true }, admin)).status, 200);
    assert.equal((await eintraege())[0].text, "zwei");

    await u.frei("/api/lernen/lexikon", { eintrag: { id: "ip", titel: "IP", aus: true } }, admin);
    assert.deepEqual((await eintraege()).find((z) => z.id === "ip"), { id: "ip", titel: "IP", aus: true });
    await u.frei("/api/lernen/lexikon", { eintrag: { id: "ip", loeschen: true } }, admin);
    assert.equal((await eintraege()).length, 1);
    for (const kaputt of [{ id: "x y", titel: "X", text: "x" }, { id: "x", text: "x" }, { id: "x", titel: "X" }, { id: "x", titel: "X", grafik: '<svg onload="x()"></svg>' }, { id: "x", loeschen: true }]) {
      assert.equal((await u.post("/api/lernen/lexikon", { eintrag: kaputt }, admin)).status, 400, JSON.stringify(kaputt));
    }
    const v = (await u.req("/api/lernen/verlauf/lexikon/brandklassen", { token: admin })).body;
    assert.deepEqual(v.map((z) => z.art), ["aendern", "aendern", "neu"]);
    assert.deepEqual(v[0].felder.text, { alt: "eins", neu: "zwei" });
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

    await u.frei("/api/lernen/aufgaben/import", { aufgaben: [{ id: "b001", type: "card", lf: "lf8", topic: "Ohm", q: "U = ?", a: "R · I" }] }, admin);
    assert.equal((await u.post("/api/lernen/meldungen", { aufgabe: "b001", q: "U = ?", text: "Einheit fehlt", vorschlag: { q: "U = ? (in V)", a: "U = R · I", unbekannt: 1 } }, lea)).status, 201);
    assert.deepEqual((await u.req("/api/lernen/meldungen", { token: lea })).body.map((x) => [x.text, x.status, x.vorschlag]), [["Einheit fehlt", "offen", undefined]]);
    const m = (await u.req("/api/lernen/meldungen", { token: admin })).body.filter((x) => !x.erledigt);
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
    await u.frei("/api/lernen/aufgaben/import", { aufgaben: [{ id: "b001", type: "card", lf: "lf8", topic: "Ohm", q: "U = ?", a: "R · I" }] }, admin);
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

test("Inhalte: Nachschlagewerk lesen alle, Moodle-Links nur Freigeschaltete, schreiben nur Admins", async () => {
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
    assert.equal((await u.frei("/api/lernen/inhalte/moodle", { inhalt }, admin, "PUT")).status, 202);
    await u.neustart();
    const t = await u.anmelden("Lea", "lernen-123");
    // Ohne Freischaltung sieht Lea keine Moodle-Links, und selbst freischalten kann sie sich nicht
    assert.equal((await u.req("/api/lernen/inhalte/moodle", { token: t })).body.inhalt, null);
    assert.equal((await u.req("/api/lernen/stand", { token: t })).body.moodle, false);
    const id = (await u.req("/api/lernen/ich", { token: t })).body.konto.id;
    assert.equal((await u.post(`/api/lernen/konten/${id}`, { moodle: true }, t, "PUT")).status, 403);
    assert.equal((await u.post(`/api/lernen/konten/${id}`, { moodle: true }, admin, "PUT")).body.moodle, true);
    assert.equal((await u.req("/api/lernen/stand", { token: t })).body.moodle, true);
    const r = await u.req("/api/lernen/inhalte/moodle", { token: t });
    assert.deepEqual(r.body.inhalt, inhalt);
    assert.equal(r.body.von, "Momo");
  } finally { await u.ende(); }
});

test("Berufe: Admin öffnet Bild und Ton, Moodle-Links je Beruf, Sicherung nimmt beides mit", async () => {
  const u = await umgebung();
  try {
    const admin = await u.anmelden("Momo", "geheim-123");
    await u.post("/api/lernen/konten", { name: "Lea", passwort: "lernen-123" }, admin);
    const lea = await u.anmelden("Lea", "lernen-123");
    const ich = async (t) => (await u.req("/api/lernen/ich", { token: t })).body;
    const beruf = async (t) => (await u.req("/api/lernen/freunde", { token: t })).body.ich.beruf;
    assert.deepEqual((await ich(lea)).berufe, ["vt"]);
    for (const t of [lea, admin]) await u.post("/api/lernen/fortschritt", { settings: { beruf: "but", examDay: "2027-05-12" } }, t);
    assert.deepEqual([await beruf(lea), await beruf(admin)], ["vt", "but"], "vor der Freigabe nur Vorschau für Admins");
    assert.equal((await u.post("/api/lernen/berufe", { offen: ["but"] }, lea, "PUT")).status, 403);
    assert.equal((await u.post("/api/lernen/berufe", { offen: ["koch"] }, admin, "PUT")).status, 400);
    assert.deepEqual((await u.post("/api/lernen/berufe", { offen: ["but"] }, admin, "PUT")).body.berufe, ["vt", "but"]);
    await u.neustart();
    assert.deepEqual((await ich(lea)).berufe, ["vt", "but"]);
    assert.equal(await beruf(lea), "but");
    const inhalt = { faecher: { ton: [{ titel: "Kurs", url: "https://example.org/kurs" }] } };
    assert.equal((await u.frei("/api/lernen/inhalte/moodle-but", { inhalt }, admin, "PUT")).status, 202);
    assert.equal((await u.req("/api/lernen/inhalte/moodle-but", { token: lea })).body.inhalt, null, "nur freigeschaltet");
    assert.deepEqual((await u.req("/api/lernen/inhalte/moodle-but", { token: admin })).body.inhalt, inhalt);
    assert.equal((await u.req("/api/lernen/inhalte/moodle", { token: admin })).body.inhalt, null);
    const v = (await u.req("/api/lernen/verlauf/moodle-but", { token: admin })).body;
    assert.equal((v.zeilen || v)[0].titel, "Moodle-Links Bild und Ton");
    const s = (await u.req("/api/lernen/sicherung", { token: admin })).body;
    const z = await umgebung();
    try {
      const a2 = await z.anmelden("Momo", "geheim-123");
      await z.post("/api/lernen/fortschritt", { settings: { examDay: "2027-05-11", minuten: 30 } }, a2);
      assert.equal((await z.post("/api/lernen/sicherung", { sicherung: s }, a2)).status, 200);
      assert.deepEqual((await z.req("/api/lernen/ich", { token: a2 })).body.berufe, ["vt", "but"]);
      const f = (await z.req("/api/lernen/fortschritt", { token: a2 })).body.settings;
      assert.deepEqual([f.beruf, f.examDay, f.minuten], ["but", "2027-05-12", 30], "Prüfungstag kommt mit dem Beruf");
    } finally { await z.ende(); }
  } finally { await u.ende(); }
});

test("Beschriften und Lösungsgrafik: Felder werden geprüft, Lösungsgrafik zählt nicht als Korrektur", async () => {
  const u = await umgebung();
  try {
    const admin = await u.anmelden("Momo", "geheim-123");
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10"/></svg>';
    const b = { id: "x.momo.sw", type: "beschriften", lf: "lf5", topic: "Scheinwerfer", q: "Beschrifte", a: "1: Linse · 2: Lampe", bild: svg, felder: [{ x: 10, y: 20, a: "Linse" }, { x: 50, y: 50, a: "Lampe" }], options: ["Reflektor"] };
    const kaputt = { ...b, id: "x.momo.kaputt", felder: [{ x: 120, y: 0, a: "Linse" }, { x: 1, y: 1, a: "Lampe" }] };
    const imp = await u.frei("/api/lernen/aufgaben/import", { aufgaben: [b, kaputt] }, admin);
    assert.equal(imp.body.neu, 1);
    assert.deepEqual(imp.body.fehlerhaft, ["x.momo.kaputt"]);
    const t = (await u.req("/api/lernen/aufgaben", { token: admin })).body.aufgaben.find((x) => x.id === "x.momo.sw");
    assert.deepEqual(t.options, ["Linse", "Lampe", "Reflektor"]);
    await u.frei("/api/lernen/aufgaben/x.momo.sw", { aufgabe: { bildLoesung: svg.replace("10", "20") } }, admin, "PUT");
    const g = await u.aufgabe("x.momo.sw", admin);
    assert.equal(g.version, 1);
    assert.match(g.bildLoesung, /20/);
  } finally { await u.ende(); }
});

test("Verbinden: Paare werden geprüft, die Lösung entsteht aus den Paaren", async () => {
  const u = await umgebung();
  try {
    const admin = await u.anmelden("Momo", "geheim-123");
    const v = { id: "x.momo.vb", type: "verbinden", lf: "lf1", topic: "Leitungen", q: "Verbinde", a: "falsch", paare: [{ l: "V", r: "PVC" }, { l: "R", r: "Gummi" }], options: ["Silikon"] };
    const kaputt = [[{ l: "V", r: "PVC" }], [{ l: "V", r: "PVC" }, { l: "V", r: "Gummi" }], [{ l: "V", r: "PVC" }, { l: "R", r: "" }], [{ l: "V", r: "PVC" }, { l: "R", r: "PVC" }]].map((paare, i) => ({ ...v, id: "x.momo.k" + i, paare }));
    const imp = await u.frei("/api/lernen/aufgaben/import", { aufgaben: [v, ...kaputt] }, admin);
    assert.equal(imp.body.neu, 1);
    assert.equal(imp.body.fehlerhaft.length, 4);
    await u.frei("/api/lernen/aufgaben/x.momo.vb", { aufgabe: { paare: [...v.paare, { l: "N", r: "Chloropren" }] } }, admin, "PUT");
    const t = await u.aufgabe("x.momo.vb", admin);
    assert.equal(t.version, 2);
    assert.equal(t.a, "V → PVC · R → Gummi · N → Chloropren");
    assert.deepEqual(t.options, ["PVC", "Gummi", "Chloropren", "Silikon"]);
  } finally { await u.ende(); }
});

test("Bilder als Antworten: Kennungen und sauberes SVG bleiben, Skripte nicht, der Lernstand bleibt", async () => {
  const u = await umgebung();
  try {
    const admin = await u.anmelden("Momo", "geheim-123");
    const a = { id: "x.momo.sk", type: "mc", lf: "lf2", topic: "Schutzmaßnahmen", q: "Welches Symbol?", a: "Quadrate", options: ["Quadrate", "Kreis", "Raute"], zusatz: true, varianten: [{ q: "Anders?", optionBilder: { Quadrate: "sk2" } }] };
    await u.frei("/api/lernen/aufgaben/import", { aufgaben: [a] }, admin);
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10"/></svg>';
    await u.frei("/api/lernen/aufgaben/x.momo.sk", { aufgabe: { optionBilder: { Quadrate: "sk2", Kreis: svg, Raute: "<svg><script>x</script></svg>", Fremd: "sk1" } } }, admin, "PUT");
    const t = await u.aufgabe("x.momo.sk", admin);
    assert.deepEqual(t.optionBilder, { Quadrate: "sk2", Kreis: svg });
    assert.equal(t.version, 1);
    assert.equal(t.zusatz, true);
    assert.deepEqual(t.varianten, a.varianten);
  } finally { await u.ende(); }
});

test("Karte wird offene Frage: Lernstand bleibt, andere Typwechsel setzen zurück", async () => {
  const u = await umgebung();
  try {
    const admin = await u.anmelden("Momo", "geheim-123");
    const k = { id: "x.momo.k1", type: "card", lf: "lf9", topic: "Produktionsablauf", q: "Phasen?", a: "Planung, Aufbau, Show, Abbau" };
    await u.frei("/api/lernen/aufgaben/import", { aufgaben: [k] }, admin);
    const r = await u.frei("/api/lernen/aufgaben/import", { aufgaben: [{ ...k, type: "open" }] }, admin);
    assert.equal(r.body.grafik, 1);
    assert.deepEqual([(await u.aufgabe("x.momo.k1", admin)).type, (await u.aufgabe("x.momo.k1", admin)).version], ["open", 1]);
    // Zurück zur Karte oder mit neuer Antwort ist es eine inhaltliche Änderung
    await u.frei("/api/lernen/aufgaben/import", { aufgaben: [{ ...k, type: "card" }] }, admin);
    assert.equal((await u.aufgabe("x.momo.k1", admin)).version, 2);
  } finally { await u.ende(); }
});

test("Kalibrierung: anonym je Aufgabe, Schwierigkeit und Zielzeit ab 5 Antworten, Korrektur setzt zurück", async () => {
  const u = await umgebung();
  try {
    const admin = await u.anmelden("Momo", "geheim-123");
    await u.frei("/api/lernen/aufgaben/import", { aufgaben: [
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
    await u.frei("/api/lernen/aufgaben/k2", { aufgabe: { a: "Newtonmeter (Nm)" } }, admin, "PUT");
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
    assert.equal(m.orientation, "portrait");
    assert.ok(m.icons.length >= 2);
    const sw = await u.req("/lernen/sw.js");
    assert.equal(sw.status, 200);
    assert.match(sw.body, /addEventListener\("fetch"/);
    assert.equal((await u.req("/lernen/icon-192.png")).status, 200);
    // Bild und Ton: dieselbe App mit eigenem Symbol
    const but = (await u.req("/lernen/manifest.webmanifest?beruf=but")).body;
    assert.deepEqual({ ...but, icons: 0 }, { ...m, icons: 0 });
    for (const i of but.icons) { assert.match(i.src, /-but\.png$/); assert.equal((await u.req(i.src)).status, 200); }
    assert.deepEqual((await u.req("/lernen/manifest.webmanifest?beruf=xyz")).body, m);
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
    await a.frei("/api/lernen/aufgaben/import", { aufgaben: [{ id: "u1", type: "card", q: "Frage?", a: "Antwort" }] }, admin);
    await a.post("/api/lernen/aufgaben/u1/bewertung", { sterne: 4 }, lea);
    await a.post("/api/lernen/fortschritt", { aenderungen: [{ liste: "state", id: "u1", wert: { box: 3, last: "2026-12-20T10:00:00Z" } }, { liste: "days", id: "2026-12-20", wert: { n: 5, ok: 4 } }] }, lea);
    await a.post("/api/lernen/fortschritt", { aenderungen: [{ liste: "cards", id: "c1", wert: { q: "Toms Karte" } }] }, tom);
    await a.post("/api/lernen/meldungen", { aufgabe: "u1", text: "Tippfehler" }, lea);
    await a.frei("/api/lernen/inhalte/moodle", { inhalt: { kurse: [1] } }, admin, "PUT");
    // Ein offenes Paket und eine offene Lexikon-Änderung ziehen mit um
    const paket = (await a.post("/api/lernen/aufgaben/import", { aufgaben: [{ id: "u2", type: "card", q: "Zwei?", a: "2" }] }, admin)).body.meldung;
    await a.post("/api/lernen/lexikon", { eintrag: { id: "lex", titel: "Lex", text: "Text" } }, admin);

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

    // Sterne gehören jetzt der zugeordneten lea, Aufgaben ändern nur Admins
    const auf = (await b.req("/api/lernen/aufgaben", { token: leaBTok })).body;
    assert.equal(auf.aufgaben[0].sterne, 4);
    assert.deepEqual(auf.meineSterne, { u1: 4 });
    assert.equal((await b.post("/api/lernen/aufgaben/u1", { aufgabe: { a: "Neue Antwort" } }, leaBTok, "PUT")).status, 403);
    assert.equal((await b.frei("/api/lernen/aufgaben/u1", { aufgabe: { a: "Neue Antwort" } }, neu, "PUT")).status, 202);
    assert.deepEqual((await b.req("/api/lernen/meldungen", { token: neu })).body.filter((m) => !m.erledigt).map((m) => m.art), ["meldung", "import", "lexikon"]);
    assert.equal((await b.req("/api/lernen/meldungen", { token: leaBTok })).body.length, 1);
    assert.equal((await b.post(`/api/lernen/meldungen/${paket}/freigeben`, {}, neu)).body.neu, 1);
    assert.deepEqual((await b.req("/api/lernen/verlauf/aufgabe/u1", { token: neu })).body.map((v) => v.art), ["aendern", "neu"]);
    const meldungenB = (await b.req("/api/lernen/meldungen", { token: neu })).body.length;
    const verlaufB = (await b.req("/api/lernen/verlauf", { token: neu })).body.length;
    assert.deepEqual((await b.req("/api/lernen/inhalte/moodle", { token: neu })).body.inhalt, { kurse: [1] });

    // Nochmal einspielen verdoppelt nichts; die hier korrigierte Aufgabe (höhere Version) bleibt
    const r2 = (await b.post("/api/lernen/sicherung", { sicherung: s, zuordnung: { [q.Tom.id]: max.id, [q.Momo.id]: "aus" } }, neu)).body;
    assert.deepEqual(r2.konten, { neu: 0, zusammengefuehrt: 2, ausgelassen: 1 });
    assert.deepEqual(r2.aufgaben, { neu: 0, aktualisiert: 0, vorhanden: 1 });
    assert.equal(r2.meldungen, 0);
    assert.equal((await b.req("/api/lernen/konten", { token: neu })).body.length, 4);
    assert.equal((await b.req("/api/lernen/meldungen", { token: neu })).body.length, meldungenB);
    assert.equal((await b.req("/api/lernen/verlauf", { token: neu })).body.length, verlaufB);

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
    assert.equal((await b.post("/api/lernen/aufgaben/u1", { aufgabe: { a: "B" } }, lea, "PUT")).status, 403);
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

test("Auskunft und Konto selbst löschen: alles drin, danach ist nichts mehr da und der Name ist überall weg", async () => {
  const u = await umgebung();
  try {
    const admin = await u.anmelden("Momo", "geheim-123");
    for (const n of ["Zoë Selbst", "Tim"]) assert.equal((await u.post("/api/lernen/konten", { name: n, passwort: "lernen-123" }, admin)).status, 201);
    const zoe = await u.anmelden("Zoë Selbst", "lernen-123"), zoe2 = await u.anmelden("Zoë Selbst", "lernen-123"), tim = await u.anmelden("Tim", "lernen-123");
    const ich = (await u.req("/api/lernen/ich", { token: zoe })).body;
    assert.deepEqual(ich.selbst, { passwort: true });
    const timId = (await u.req("/api/lernen/ich", { token: tim })).body.konto.id, id = ich.konto.id;
    await u.frei("/api/lernen/aufgaben", { aufgabe: { id: "s1", type: "card", lf: "lf1", topic: "T", q: "Frage?", a: "Antwort" } }, admin);
    await u.post("/api/lernen/aufgaben/s1/bewertung", { sterne: 4 }, zoe);
    await u.post("/api/lernen/fortschritt", { aenderungen: [{ liste: "state", id: "s1", wert: { last: "x" } }], settings: { examDay: "2027-05-11" } }, zoe);
    const offen = (await u.post("/api/lernen/meldungen", { aufgabe: "s1", text: "Tippfehler" }, zoe)).body;
    await u.post("/api/lernen/freunde/anfragen", { konto: timId }, zoe);
    await u.post(`/api/lernen/freunde/anfragen/${id}`, { annehmen: true }, tim);
    assert.equal((await u.post("/api/lernen/spiele", { art: "stimmt", gegner: [timId] }, zoe)).status < 500, true);
    // Zoë hat auch eine Aufgabe geändert: Meldung mit Vorschlag, freigegeben
    const m = (await u.post("/api/lernen/meldungen", { aufgabe: "s1", text: "besser", vorschlag: { a: "Neue Antwort" } }, zoe)).body;
    assert.equal((await u.post(`/api/lernen/meldungen/${m.id}/freigeben`, {}, admin)).status, 200);

    const d = (await u.req("/api/lernen/ich/daten", { token: zoe })).body;
    assert.equal(d.konto.name, "Zoë Selbst");
    assert.deepEqual(d.konto.anmeldung, ["Name und Passwort"]);
    assert.equal(d.anmeldungen.length, 2);
    assert.equal(d.lernstand.einstellungen.examDay, "2027-05-11");
    assert.ok(d.lernstand.state.s1);
    assert.deepEqual(d.sterne, { s1: 4 });
    assert.equal(d.meldungen.length, 2);
    assert.equal(d.aenderungen.length, 1);
    assert.equal(d.freunde.freunde[0].name, "Tim");
    const text = JSON.stringify(d);
    assert.ok(!text.includes(timId) && !/"(hash|salt|token)"/.test(text), "keine fremden Nummern, keine Geheimnisse");
    assert.equal((await u.req("/api/lernen/ich/daten")).status, 401);
    assert.deepEqual((await u.req("/api/lernen/ich/daten", { token: tim })).body.sterne, {});

    // Nur mit dem richtigen Passwort
    assert.equal((await u.post("/api/lernen/ich", {}, zoe, "DELETE")).status, 403);
    assert.equal((await u.post("/api/lernen/ich", { passwort: "falsch-123" }, zoe, "DELETE")).status, 403);
    assert.equal((await u.post("/api/lernen/ich", { name: "Zoë Selbst" }, zoe, "DELETE")).status, 403);
    assert.equal((await u.post("/api/lernen/ich", { passwort: "lernen-123" }, zoe, "DELETE")).status, 200);

    for (const t of [zoe, zoe2]) assert.equal((await u.req("/api/lernen/ich", { token: t })).status, 401);
    assert.equal(await u.anmelden("Zoë Selbst", "lernen-123"), undefined);
    assert.equal((await u.req("/api/lernen/freunde", { token: tim })).body.freunde.length, 0);
    assert.ok((await u.req("/api/lernen/meldungen", { token: admin })).body.some((x) => x.id === offen.id && x.von === "Gelöschtes Konto"), "offene Meldung bleibt ohne Namen");
    assert.equal((await u.aufgabe("s1", admin)).a, "Neue Antwort");
    await u.neustart();
    // In keiner Datei steht noch der Name. Die Kontonummer bleibt nur in Spielen mit anderen, die nach 14 Tagen verschwinden.
    const alle = fs.readdirSync(path.join(u.dataDir, "lernen"), { recursive: true }).map((f) => path.join(u.dataDir, "lernen", f)).filter((f) => fs.statSync(f).isFile());
    for (const f of alle) {
      const t = fs.readFileSync(f, "utf8");
      assert.ok(!t.includes("Zoë Selbst"), `Name noch in ${path.basename(f)}`);
      if (path.basename(f) !== "spiele.json") assert.ok(!t.includes(id), `Nummer noch in ${path.basename(f)}`);
    }
    assert.equal((await u.req("/api/lernen/ich", { token: tim })).status, 200);
  } finally { await u.ende(); }
});

test("Konto selbst löschen: der letzte Admin und der letzte Super-Admin bleiben, Fehlversuche sind begrenzt", async () => {
  const u = await umgebung();
  try {
    const momo = await u.anmelden("Momo", "geheim-123");
    assert.equal((await u.post("/api/lernen/ich", { passwort: "geheim-123" }, momo, "DELETE")).status, 409);
    await u.post("/api/lernen/konten", { name: "Zweite", passwort: "lernen-123", rolle: "admin" }, momo);
    assert.equal((await u.post("/api/lernen/ich", { passwort: "geheim-123" }, momo, "DELETE")).status, 409, "einziger Super-Admin");
    const zweite = await u.anmelden("Zweite", "lernen-123");
    for (let i = 0; i < 10; i++) assert.equal((await u.post("/api/lernen/ich", { passwort: "falsch-123" }, zweite, "DELETE")).status, 403);
    assert.equal((await u.post("/api/lernen/ich", { passwort: "lernen-123" }, zweite, "DELETE")).status, 429);
  } finally { await u.ende(); }
});
