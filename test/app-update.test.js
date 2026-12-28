import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { starteServer } from "../src/server.js";
import { istNeuer } from "../src/app-update.js";

const html = (v) => `<!DOCTYPE html>\n<!-- Prüfungsplaner ${v} -->\n<html lang="de"><head><meta charset="utf-8">\n<meta name="version" content="${v}"></head></html>`;
const sha = (s) => crypto.createHash("sha256").update(s).digest("hex");

// Server mit nachgebautem GitHub. gh.app: neueste Version, gh.inhalt: was der Download liefert
const umgebung = async (gh) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "app-update-"));
  const anfragen = [];
  const holenUpdate = async (u) => {
    anfragen.push(u);
    if (gh.aus) throw new Error("kein Netz");
    if (u === "https://api.github.com/repos/Nomisimo/Klausurplaner-/releases/latest")
      return Response.json({ tag_name: `v${gh.app}`, assets: [{ name: "pruefungsplaner.html", ...(gh.ohneSumme ? {} : { digest: `sha256:${sha(html(gh.app))}` }) }] });
    if (u === "https://api.github.com/repos/Nomisimo/Planer-Server/releases/latest") return gh.serverFehler ? new Response("", { status: 500 }) : Response.json({ tag_name: "v99.0.0", assets: [] });
    if (u === `https://github.com/Nomisimo/Klausurplaner-/releases/download/v${gh.app}/pruefungsplaner.html`) return new Response(gh.inhalt ?? html(gh.app));
    throw new Error(`Unerwartete Adresse ${u}`);
  };
  const srv = await starteServer({ port: 0, dataDir, host: "127.0.0.1", lernen: { adminName: "Momo", adminPasswort: "geheim-123", holenUpdate } });
  const req = async (method, p, token, body) => {
    const r = await fetch(`http://127.0.0.1:${srv.port}${p}`, { method, headers: { "Content-Type": "application/json", Authorization: `Bearer ${token || ""}` }, body: body && JSON.stringify(body) });
    const text = await r.text();
    try { return { status: r.status, body: JSON.parse(text) }; } catch { return { status: r.status, body: text }; }
  };
  const anmelden = async (name, passwort) => (await req("POST", "/api/lernen/anmelden", "", { name, passwort })).body.token;
  return { req, anmelden, anfragen, admin: await anmelden("Momo", "geheim-123"), ende: () => srv.stop() };
};
const WEG = "/api/lernen/app/update";

test("Versionen vergleichen", () => {
  assert.ok(istNeuer("0.10.0", "0.9.3"));
  assert.ok(istNeuer("0.2.0", "0.2.0-beta.1"));
  assert.ok(!istNeuer("0.2.0-beta.1", "0.2.0"));
  assert.ok(!istNeuer("0.2.0", "0.2.0"));
  assert.ok(!istNeuer("quatsch", "0.2.0"));
});

test("Web-App-Update: aus dem Release holen, danach aktuell, neuere bleibt", async () => {
  const gh = { app: "0.15.0" };
  const u = await umgebung(gh);
  try {
    let s = (await u.req("GET", WEG, u.admin)).body;
    assert.deepEqual([s.app.installiert, s.app.neueste, s.app.neu], [null, "0.15.0", true]);
    assert.deepEqual([s.server.neueste, s.server.neu], ["99.0.0", true]);

    await u.req("PUT", "/api/lernen/app", u.admin, { html: html("0.14.0") });
    s = (await u.req("GET", WEG, u.admin)).body;
    assert.deepEqual([s.app.installiert, s.app.neu], ["0.14.0", true]);
    assert.equal(u.anfragen.length, 2, "GitHub wird nicht bei jedem Aufruf gefragt");

    // Zwei gleichzeitig: ein Download
    const [a, b] = await Promise.all([u.req("POST", WEG, u.admin), u.req("POST", WEG, u.admin)]);
    assert.deepEqual(a.body, { ok: true, geaendert: true, version: "0.15.0", vorher: "0.14.0" });
    assert.equal(b.status, 200);
    assert.equal(u.anfragen.filter((x) => x.includes("/download/")).length, 1);
    assert.equal((await u.req("GET", "/lernen")).body, html("0.15.0"));
    assert.equal((await u.req("GET", WEG, u.admin)).body.app.neu, false);
    assert.equal((await u.req("POST", WEG, u.admin)).body.geaendert, false);

    await u.req("PUT", "/api/lernen/app", u.admin, { html: html("0.16.0") });
    assert.equal((await u.req("POST", WEG, u.admin)).body.geaendert, false);
    assert.equal((await u.req("GET", "/lernen")).body, html("0.16.0"));
  } finally { await u.ende(); }
});

test("Web-App-Update: nur Admins", async () => {
  const u = await umgebung({ app: "0.15.0" });
  try {
    await u.req("POST", "/api/lernen/konten", u.admin, { name: "Lea", passwort: "lernen-123" });
    const lea = await u.anmelden("Lea", "lernen-123");
    for (const m of ["GET", "POST"]) {
      assert.equal((await u.req(m, WEG)).status, 401);
      assert.equal((await u.req(m, WEG, lea)).status, 403);
    }
    assert.equal(u.anfragen.length, 0);
  } finally { await u.ende(); }
});

test("Web-App-Update: bei falscher oder fehlender Prüfsumme und ohne Netz bleibt die alte Fassung", async () => {
  for (const [gh, text] of [
    [{ app: "0.15.0", inhalt: html("0.15.0") + "<script>böse()</script>" }, /Prüfsumme/],
    [{ app: "0.15.0", ohneSumme: true }, /Prüfsumme/],
    [{ app: "0.15.0", aus: true }, /nicht erreichbar/],
  ]) {
    const u = await umgebung(gh);
    try {
      await u.req("PUT", "/api/lernen/app", u.admin, { html: html("0.14.0") });
      const r = await u.req("POST", WEG, u.admin);
      assert.equal(r.status, 502);
      assert.match(r.body.error, text);
      assert.equal((await u.req("GET", "/lernen")).body, html("0.14.0"));
    } finally { await u.ende(); }
  }
});

test("Web-App-Update: geht auch, wenn nur die Abfrage zum Planer-Server scheitert", async () => {
  const u = await umgebung({ app: "0.15.0", serverFehler: true });
  try {
    const s = (await u.req("GET", WEG, u.admin)).body;
    assert.deepEqual([s.app.neu, s.server.neueste, s.server.neu], [true, null, false]);
    assert.equal((await u.req("POST", WEG, u.admin)).body.version, "0.15.0");
  } finally { await u.ende(); }
});
