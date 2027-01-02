import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { starteServer } from "../src/server.js";
import { zitadelAusUmgebung } from "../src/zitadel.js";

const ISSUER = "https://auth.example.org";
const cfg = { issuer: ISSUER, clientId: "c1", basis: "https://planer.example.org", org: "org1", admins: ["111"], tokenTage: 7, knopf: "Mit Zitadel anmelden" };

const umgebung = async (konto) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "zitadel-"));
  // nachgebauter Login-Server: gibt für jeden Code das id_token des aktuellen Kontos heraus
  const anfragen = [];
  const holen = async (u, init) => {
    anfragen.push({ u, body: new URLSearchParams(init.body) });
    const c = { iss: ISSUER, aud: ["c1", "projekt"], azp: "c1", exp: Date.now() / 1000 + 600, ...konto.claims };
    return { status: 200, json: async () => ({ id_token: `x.${Buffer.from(JSON.stringify(c)).toString("base64url")}.y` }) };
  };
  const srv = await starteServer({ port: 0, dataDir, host: "127.0.0.1", lernen: { zitadel: cfg, holen } });
  const basis = `http://127.0.0.1:${srv.port}`;
  const anmelden = async ({ stateAendern = false } = {}) => {
    const r1 = await fetch(`${basis}/lernen/anmelden`, { redirect: "manual" });
    assert.equal(r1.status, 302);
    const ziel = new URL(r1.headers.get("location"));
    assert.equal(ziel.origin + ziel.pathname, `${ISSUER}/oauth/v2/authorize`);
    assert.equal(ziel.searchParams.get("redirect_uri"), "https://planer.example.org/lernen/callback");
    assert.equal(ziel.searchParams.get("code_challenge_method"), "S256");
    assert.match(ziel.searchParams.get("scope"), /urn:zitadel:iam:org:id:org1/);
    const cookie = r1.headers.get("set-cookie").split(";")[0];
    assert.match(r1.headers.get("set-cookie"), /HttpOnly/);
    konto.claims.nonce ??= ziel.searchParams.get("nonce");
    const state = stateAendern ? "falsch" : ziel.searchParams.get("state");
    const r2 = await fetch(`${basis}/lernen/callback?code=abc&state=${encodeURIComponent(state)}`, { headers: { cookie } });
    const text = await r2.text();
    const m = text.match(/"pruefungsplaner:token","([^"]+)"/);
    return { status: r2.status, token: m && m[1], text, verifier: anfragen.at(-1)?.body.get("code_verifier"), challenge: ziel.searchParams.get("code_challenge") };
  };
  const req = async (p, token, init = {}) => {
    const r = await fetch(basis + p, { ...init, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) } });
    const t = await r.text();
    try { return { status: r.status, body: JSON.parse(t) }; } catch { return { status: r.status, body: t }; }
  };
  // Android-App: Anmeldung mit App-Kennzeichen, Rücksprung mit Einmal-Code
  const appAnmelden = async (challenge) => {
    const r1 = await fetch(`${basis}/lernen/anmelden?app=${challenge}`, { redirect: "manual" });
    if (r1.status !== 302) return { status: r1.status };
    const ziel = new URL(r1.headers.get("location"));
    konto.claims.nonce = ziel.searchParams.get("nonce");
    const cookie = r1.headers.get("set-cookie").split(";")[0];
    const r2 = await fetch(`${basis}/lernen/callback?code=abc&state=${encodeURIComponent(ziel.searchParams.get("state"))}`, { headers: { cookie } });
    const text = await r2.text();
    const m = text.match(/dev\.pruefungsplaner:\/\/anmeldung\?code=([\w-]+)/);
    return { status: r2.status, code: m && m[1], text };
  };
  return { anmelden, appAnmelden, basis, req, dataDir, anfragen, ende: () => srv.stop() };
};

test("Zitadel: Anmeldung legt Konto an, Admin aus Liste, gleiches Konto beim zweiten Mal", async () => {
  const konto = { claims: { sub: "111", preferred_username: "silas", "urn:zitadel:iam:user:resourceowner:id": "org1" } };
  const u = await umgebung(konto);
  try {
    const a = await u.anmelden();
    assert.equal(a.status, 200);
    assert.ok(a.token);
    // PKCE: Verifier passt zur Challenge
    const crypto = await import("node:crypto");
    assert.equal(crypto.createHash("sha256").update(a.verifier).digest("base64url"), a.challenge);
    const ich = (await u.req("/api/lernen/ich", a.token)).body.konto;
    assert.equal(ich.name, "silas");
    assert.equal(ich.rolle, "admin");
    konto.claims.nonce = undefined;
    const b = await u.anmelden();
    assert.equal((await u.req("/api/lernen/ich", b.token)).body.konto.id, ich.id);
    // Passwort-Anmeldung geht ohne gesetztes Passwort nicht (und wirft keinen Serverfehler)
    assert.equal((await u.req("/api/lernen/anmelden", "", { method: "POST", body: JSON.stringify({ name: "silas", passwort: "irgendwas-1" }) })).status, 401);
    // Passwort für die PC-App setzen, ohne altes
    assert.equal((await u.req("/api/lernen/passwort", a.token, { method: "POST", body: JSON.stringify({ neu: "pc-app-123" }) })).status, 200);
    assert.equal((await u.req("/api/lernen/anmelden", "", { method: "POST", body: JSON.stringify({ name: "silas", passwort: "pc-app-123" }) })).status, 200);
    // danach braucht es das alte Passwort
    assert.equal((await u.req("/api/lernen/passwort", a.token, { method: "POST", body: JSON.stringify({ neu: "anders-123" }) })).status, 403);
  } finally { await u.ende(); }
});

test("Zitadel: zweites Konto ist kein Admin, gleicher Name bekommt Zusatz", async () => {
  const konto = { claims: { sub: "111", preferred_username: "lea", "urn:zitadel:iam:user:resourceowner:id": "org1" } };
  const u = await umgebung(konto);
  try {
    await u.anmelden();
    konto.claims = { sub: "222", preferred_username: "Lea", "urn:zitadel:iam:user:resourceowner:id": "org1" };
    const b = await u.anmelden();
    const ich = (await u.req("/api/lernen/ich", b.token)).body.konto;
    assert.equal(ich.name, "Lea 2");
    assert.equal(ich.rolle, "lernen");
    // Ohne eigenes Passwort bestätigt der Name das Löschen. Wer sich danach wieder anmeldet, fängt neu an.
    assert.deepEqual((await u.req("/api/lernen/ich", b.token)).body.selbst, { passwort: false });
    const weg = (name) => fetch(`${u.basis}/api/lernen/ich`, { method: "DELETE", headers: { "Content-Type": "application/json", Authorization: `Bearer ${b.token}` }, body: JSON.stringify({ name }) });
    assert.equal((await weg("lea")).status, 403);
    assert.equal((await weg("lea 2")).status, 200);
    assert.equal((await u.req("/api/lernen/ich", b.token)).status, 401);
    delete konto.claims.nonce; // neue Anmeldung, neuer Einmal-Wert
    const c = await u.anmelden();
    assert.notEqual((await u.req("/api/lernen/ich", c.token)).body.konto.id, ich.id);
  } finally { await u.ende(); }
});

test("Zitadel: falscher state, falsche Nonce, fremde Organisation, fremder Client werden abgelehnt", async () => {
  const konto = { claims: { sub: "333", preferred_username: "x", "urn:zitadel:iam:user:resourceowner:id": "org1" } };
  const u = await umgebung(konto);
  try {
    const n = u.anfragen.length;
    assert.equal((await u.anmelden({ stateAendern: true })).status, 400);
    assert.equal(u.anfragen.length, n, "ohne passenden state wird kein Token geholt");
    konto.claims.nonce = "falsch";
    assert.equal((await u.anmelden()).status, 400);
    konto.claims = { sub: "333", preferred_username: "x", "urn:zitadel:iam:user:resourceowner:id": "andere" };
    assert.equal((await u.anmelden()).status, 400);
    konto.claims = { sub: "333", preferred_username: "x", "urn:zitadel:iam:user:resourceowner:id": "org1", aud: "fremd", azp: "fremd" };
    assert.equal((await u.anmelden()).status, 400);
    // ohne Cookie
    assert.equal((await u.req("/lernen/callback?code=a&state=b")).status, 400);
  } finally { await u.ende(); }
});

test("Zitadel: Web-App bekommt den Anmelde-Knopf ohne Umleitung, ohne Zitadel bleibt sie unverändert", async () => {
  const u = await umgebung({ claims: {} });
  try {
    fs.writeFileSync(path.join(u.dataDir, "lernen", "app.html"), "<!DOCTYPE html><html><head><title>A</title></head><body></body></html>");
    const r = await u.req("/lernen");
    assert.equal(r.status, 200);
    assert.match(r.body, /<head><script>.*b\.onclick=function\(\)\{location\.href="\/lernen\/anmelden"\}/s);
    // nur ein Knopf: ohne Klick geht es nicht zu Zitadel, sonst kämen Konten aus der App nicht hinein
    assert.equal(r.body.match(/location\b/g).length, 1);
  } finally { await u.ende(); }
  assert.equal(zitadelAusUmgebung({}), null);
  assert.equal(zitadelAusUmgebung({ ZITADEL_ISSUER: "https://a", ZITADEL_CLIENT_ID: "c" }), null);
  const c = zitadelAusUmgebung({ ZITADEL_ISSUER: "https://a/", ZITADEL_CLIENT_ID: "c", OEFFENTLICHE_URL: "https://p/", ZITADEL_ADMINS: "1, 2" });
  assert.deepEqual([c.issuer, c.basis, c.admins, c.tokenTage], ["https://a", "https://p", ["1", "2"], 7]);
});

test("Zitadel: Android-App bekommt Einmal-Code, nur mit dem Geheimnis einlösbar", async () => {
  const crypto = await import("node:crypto");
  const konto = { claims: { sub: "222", preferred_username: "momo", "urn:zitadel:iam:user:resourceowner:id": "org1" } };
  const u = await umgebung(konto);
  try {
    const info = await u.req("/lernen/app-info");
    assert.deepEqual(info.body, { zitadel: true, knopf: "Mit Zitadel anmelden" });
    // App-Info ist von überall lesbar (CORS), die App läuft unter einer anderen Adresse
    assert.equal((await fetch(`${u.basis}/lernen/app-info`)).headers.get("access-control-allow-origin"), "*");

    const geheim = crypto.randomBytes(32).toString("base64url");
    const challenge = crypto.createHash("sha256").update(geheim).digest("base64url");
    const a = await u.appAnmelden(challenge);
    assert.equal(a.status, 200);
    assert.ok(a.code, "Rücksprung in die App mit Code");
    assert.doesNotMatch(a.text, /pruefungsplaner:token/, "kein Token im Browser");

    // falsches Geheimnis: abgewiesen, und der Code ist danach verbraucht
    const falsch = await u.req("/lernen/app-token", null, { method: "POST", body: JSON.stringify({ code: a.code, geheim: "x".repeat(43) }) });
    assert.equal(falsch.status, 400);
    const danach = await u.req("/lernen/app-token", null, { method: "POST", body: JSON.stringify({ code: a.code, geheim }) });
    assert.equal(danach.status, 400);

    // neuer Versuch, richtig eingelöst
    const b = await u.appAnmelden(challenge);
    const gut = await u.req("/lernen/app-token", null, { method: "POST", body: JSON.stringify({ code: b.code, geheim }) });
    assert.equal(gut.status, 200);
    assert.equal(gut.body.name, "momo");
    const ich = (await u.req("/api/lernen/ich", gut.body.token)).body.konto;
    assert.equal(ich.name, "momo");
    assert.equal(ich.rolle, "lernen");
    // zweites Einlösen geht nicht
    const nochmal = await u.req("/lernen/app-token", null, { method: "POST", body: JSON.stringify({ code: b.code, geheim }) });
    assert.equal(nochmal.status, 400);

    // ungültiges App-Kennzeichen: keine Weiterleitung zu Zitadel
    assert.equal((await u.appAnmelden("kurz")).status, 400);
    // Web-Anmeldung ohne app geht unverändert
    delete konto.claims.nonce;
    const w = await u.anmelden();
    assert.equal(w.status, 200);
    assert.ok(w.token);
  } finally {
    await u.ende();
  }
});
