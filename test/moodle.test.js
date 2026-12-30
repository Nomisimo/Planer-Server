import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { starteServer } from "../src/server.js";
import { moodleBasis, dateiPfad } from "../src/moodle.js";

const PDF = Buffer.from("%PDF-1.4 Testblatt");

// Nachgebaute Moodle: antwortet wie login/token.php, REST und pluginfile.php
const testMoodle = async () => {
  const anfragen = [];
  let gueltig = "schluessel-1";
  const srv = http.createServer(async (req, res) => {
    let roh = "";
    for await (const c of req) roh += c;
    const f = Object.fromEntries(new URLSearchParams(roh));
    anfragen.push({ url: req.url, f });
    const json = (o, status = 200) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(o)); };
    if (req.url === "/login/token.php") return f.username === "lea.schule" && f.password === "schulpasswort" && f.service === "moodle_mobile_app" ? json({ token: gueltig, privatetoken: null }) : json({ error: "Ungültige Anmeldedaten", errorcode: "invalidlogin" });
    if (f.wsfunction === "core_course_get_contents") {
      if (f.wstoken !== gueltig) return json({ exception: "x", errorcode: "invalidtoken" });
      if (f.courseid !== "12") return json({ exception: "x", errorcode: "requireloginerror" });
      return json([
        { id: 500, visible: 1, modules: [{ id: 91, name: "Licht &amp; Ton", contextid: 7001, visible: 1, uservisible: true }, { id: 92, name: "geheim", contextid: 7002, visible: 0 }] },
        { id: 501, visible: 0, modules: [{ id: 93, name: "verborgen", contextid: 7003 }] },
      ]);
    }
    if (req.url === "/webservice/rest/server.php") return json({ fullname: "Lea Beispiel", userid: 7 });
    if (req.url.startsWith("/webservice/pluginfile.php/")) {
      if (f.token !== gueltig) return json({ error: "Token ungültig", errorcode: "invalidtoken" });
      if (req.url.includes("fehlt")) return json({ error: "Datei fehlt", errorcode: "filenotfound" }, 404);
      if (req.url.includes("umleitung")) { res.writeHead(302, { Location: "https://woanders.example/" }); return res.end(); }
      res.writeHead(200, { "Content-Type": "application/pdf", "Content-Length": PDF.length });
      return res.end(PDF);
    }
    res.writeHead(404).end();
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${srv.address().port}`, anfragen, ablaufen: () => { gueltig = "schluessel-2"; }, ende: () => new Promise((r) => { srv.closeAllConnections(); srv.close(r); }) };
};

const umgebung = async (moodleUrl) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "moodle-"));
  const srv = await starteServer({ port: 0, dataDir, host: "127.0.0.1", lernen: { adminName: "Momo", adminPasswort: "geheim-123", moodleUrl } });
  const req = (method, p, token, body) => fetch(`http://127.0.0.1:${srv.port}/api/lernen${p}`, { method, headers: { Authorization: `Bearer ${token}` }, body: body && JSON.stringify(body) });
  const rj = async (...a) => { const r = await req(...a); return { status: r.status, body: await r.json() }; };
  const admin = (await rj("POST", "/anmelden", "", { name: "Momo", passwort: "geheim-123" })).body.token;
  const lea = (await rj("POST", "/konten", admin, { name: "Lea", passwort: "lernen-123" })).body;
  const leaToken = (await rj("POST", "/anmelden", "", { name: "Lea", passwort: "lernen-123" })).body.token;
  return { req, rj, admin, lea, leaToken, dataDir, datei: path.join(dataDir, "lernen", "moodle-konten.json"), ende: () => srv.stop() };
};

test("Moodle: Adressen werden streng geprüft", () => {
  assert.equal(moodleBasis("https://m.example/course/view.php?id=1"), "https://m.example");
  assert.equal(moodleBasis("https://m.example/moodle/mod/page/view.php?id=1"), "https://m.example/moodle");
  assert.equal(moodleBasis("http://m.example/course/view.php?id=1"), "");
  assert.equal(moodleBasis("https://m.example/"), "");
  const b = "https://m.example";
  assert.equal(dateiPfad("https://m.example/pluginfile.php/12/mod_resource/content/3/AB%201.pdf?forcedownload=1", b), "/12/mod_resource/content/3/AB%201.pdf");
  assert.equal(dateiPfad("https://m.example/webservice/pluginfile.php/12/a/b.pdf", b), "/12/a/b.pdf");
  for (const u of ["https://m.example.boese.de/pluginfile.php/1/a.pdf", "https://m.example@boese.de/pluginfile.php/1/a.pdf", "http://m.example/pluginfile.php/1/a.pdf", "https://m.example/pluginfile.php/1/../../login/token.php", "https://m.example/pluginfile.php/1/%2e%2e/%2e%2e/login/token.php", "https://m.example/course/view.php?id=1", "file:///etc/passwd", "", null]) assert.equal(dateiPfad(u, b), null, String(u));
});

test("Moodle: freischalten, verbinden, Datei holen, trennen", async () => {
  const m = await testMoodle();
  const u = await umgebung(m.url);
  const blatt = { url: `${m.url}/pluginfile.php/12/mod_resource/content/3/AB%201.pdf` };
  try {
    assert.equal((await u.rj("GET", "/moodle/konto", u.leaToken)).status, 403);
    assert.equal((await u.rj("POST", "/moodle/datei", u.leaToken, blatt)).status, 403);
    await u.rj("PUT", `/konten/${u.lea.id}`, u.admin, { moodle: true });
    assert.deepEqual((await u.rj("GET", "/moodle/konto", u.leaToken)).body, { url: m.url, verbunden: false });

    const ohne = await u.rj("POST", "/moodle/datei", u.leaToken, blatt);
    assert.equal(ohne.status, 409);
    assert.equal(ohne.body.grund, "moodle-verbinden");

    // Falsches Moodle-Passwort darf nicht 401 sein: das würde in der App vom Prüfungsplaner abmelden
    assert.equal((await u.rj("POST", "/moodle/konto", u.leaToken, { name: "lea.schule", passwort: "falsch" })).status, 403);
    const v = await u.rj("POST", "/moodle/konto", u.leaToken, { name: "lea.schule", passwort: "schulpasswort" });
    assert.equal(v.status, 200);
    assert.equal(v.body.name, "Lea Beispiel");
    assert.equal(v.body.token, undefined);

    // Kein Passwort auf der Platte, Datei nur für den Server lesbar, nichts davon in der Sicherung
    const text = fs.readFileSync(u.datei, "utf8");
    assert.ok(text.includes("schluessel-1") && !text.includes("schulpasswort"));
    assert.equal(fs.statSync(u.datei).mode & 0o077, 0);
    assert.ok(!JSON.stringify((await u.rj("GET", "/sicherung", u.admin)).body).includes("schluessel-1"));

    const d = await u.req("POST", "/moodle/datei", u.leaToken, blatt);
    assert.equal(d.status, 200);
    assert.equal(d.headers.get("content-type"), "application/pdf");
    assert.deepEqual(Buffer.from(await d.arrayBuffer()), PDF);
    assert.ok(!m.anfragen.some((a) => a.url.includes("schluessel")), "Schlüssel steht nie in der Adresse");

    // Der Zugang gehört nur Lea
    assert.equal((await u.rj("POST", "/moodle/datei", u.admin, blatt)).body.grund, "moodle-verbinden");
    assert.equal((await u.rj("POST", "/moodle/datei", u.leaToken, { url: "https://boese.example/pluginfile.php/1/a.pdf" })).status, 400);
    assert.equal((await u.rj("POST", "/moodle/datei", u.leaToken, { url: `${m.url}/pluginfile.php/1/fehlt.pdf` })).status, 404);
    assert.equal((await u.rj("POST", "/moodle/datei", u.leaToken, { url: `${m.url}/pluginfile.php/1/umleitung.pdf` })).status, 502);

    m.ablaufen();
    assert.equal((await u.rj("POST", "/moodle/datei", u.leaToken, blatt)).body.grund, "moodle-verbinden");
    assert.equal((await u.rj("GET", "/moodle/konto", u.leaToken)).body.verbunden, false);

    // Trennen, Freischaltung zurücknehmen und Konto löschen entfernen den Schlüssel
    const verbinden = () => u.rj("POST", "/moodle/konto", u.leaToken, { name: "lea.schule", passwort: "schulpasswort" });
    const gespeichert = () => Object.keys(JSON.parse(fs.readFileSync(u.datei, "utf8"))).length;
    await verbinden();
    assert.equal((await u.rj("DELETE", "/moodle/konto", u.leaToken)).body.verbunden, false);
    assert.equal(gespeichert(), 0);
    await verbinden();
    await u.rj("PUT", `/konten/${u.lea.id}`, u.admin, { moodle: false });
    assert.equal(gespeichert(), 0);
    await u.rj("PUT", `/konten/${u.lea.id}`, u.admin, { moodle: true });
    await verbinden();
    await u.rj("DELETE", `/konten/${u.lea.id}`, u.admin);
    assert.equal(gespeichert(), 0);
  } finally { await u.ende(); await m.ende(); }
});

test("Moodle: Fehlversuche werden gebremst, ohne Adresse und ohne Netz kommt eine klare Meldung", async () => {
  const m = await testMoodle();
  const u = await umgebung(m.url);
  try {
    for (let i = 0; i < 5; i++) assert.equal((await u.rj("POST", "/moodle/konto", u.admin, { name: "x", passwort: "y" })).status, 403);
    const vorher = m.anfragen.length;
    assert.equal((await u.rj("POST", "/moodle/konto", u.admin, { name: "x", passwort: "y" })).status, 429);
    assert.equal(m.anfragen.length, vorher);
  } finally { await u.ende(); await m.ende(); }

  const o = await umgebung("");
  try {
    assert.equal((await o.rj("GET", "/moodle/konto", o.admin)).body.url, "");
    assert.equal((await o.rj("POST", "/moodle/konto", o.admin, { name: "x", passwort: "y" })).status, 409);
    // Adresse aus den Kurs-Links der Admins
    const kursLinks = path.join(o.dataDir, "lernen", "inhalte", "moodle.json");
    fs.writeFileSync(kursLinks, JSON.stringify({ inhalt: { faecher: { licht: [{ titel: "LS01", url: "https://moodle.example/course/view.php?id=1" }] } } }));
    assert.equal((await o.rj("GET", "/moodle/konto", o.admin)).body.url, "https://moodle.example");
  } finally { await o.ende(); }

  const w = await umgebung("http://127.0.0.1:1");
  try { assert.equal((await w.rj("POST", "/moodle/konto", w.admin, { name: "x", passwort: "y" })).status, 502); } finally { await w.ende(); }
});

test("Moodle: Stellen im Kurs, einmal geholt für alle Freigeschalteten", async () => {
  const m = await testMoodle();
  const u = await umgebung(m.url);
  try {
    const inhalt = { kurse: { LS01: { titel: "a", url: `${m.url}/course/view.php?id=12` } }, faecher: { ton: [{ titel: "b", url: `${m.url}/course/view.php?id=13` }] } };
    const e = (await u.rj("PUT", "/inhalte/moodle", u.admin, { inhalt })).body;
    assert.equal((await u.rj("POST", `/meldungen/${e.id}/freigeben`, u.admin, {})).status, 200);
    assert.equal((await u.rj("GET", "/moodle/stellen", u.leaToken)).status, 403);
    // Ohne verbundenes Konto fragt niemand bei Moodle nach
    assert.deepEqual((await u.rj("GET", "/moodle/stellen", u.admin)).body, { module: {}, kontext: {} });
    await u.rj("PUT", `/konten/${u.lea.id}`, u.admin, { moodle: true });
    await u.rj("POST", "/moodle/konto", u.leaToken, { name: "lea.schule", passwort: "schulpasswort" });
    const soll = { module: { 91: [500, "Licht & Ton"] }, kontext: { 7001: 91 } };
    assert.deepEqual((await u.rj("GET", "/moodle/stellen", u.leaToken)).body, soll);
    const fragen = () => m.anfragen.filter((a) => a.f.wsfunction === "core_course_get_contents").length;
    assert.equal(fragen(), 2);
    assert.deepEqual((await u.rj("GET", "/moodle/stellen", u.leaToken)).body, soll);
    assert.deepEqual((await u.rj("GET", "/moodle/stellen", u.admin)).body, soll);
    assert.equal(fragen(), 2);
  } finally {
    await u.ende();
    await m.ende();
  }
});
