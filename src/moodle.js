// Moodle-Konto verbinden und Dateien (PDFs) holen, je Person mit eigenem Zugang.
//
// Grundlage ist der App-Zugang von Moodle (derselbe wie in der offiziellen Moodle-App):
//   login/token.php                 Name und Passwort → Zugangsschlüssel (Token)
//   webservice/rest/server.php      Name der verbundenen Person
//   webservice/pluginfile.php       Datei, wenn die Person sie in Moodle auch sehen darf
//
// Das Moodle-Passwort wird nur durchgereicht und nie gespeichert. Gespeichert wird der Schlüssel in
//   <DATA_DIR>/lernen/moodle-konten.json   { konto: { url, token, name, seit } }   (nur für den Server lesbar)
// Er steht nicht in Sicherungen und geht nie an die App.
//
// Adresse der Moodle: MOODLE_URL oder, ohne die Angabe, aus den Kurs-Links der Admins, sonst aus den Quellen der Aufgaben.
import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

const DIENST = "moodle_mobile_app";
const FRIST = 20_000;
const FEHLVERSUCHE = 5; // je Konto in 15 Minuten, damit Moodle das Konto nicht sperrt

const fehler = (status, text, grund) => Object.assign(new Error(text), { status, ...(grund ? { grund } : {}) });
const verbinden = (text) => fehler(409, text, "moodle-verbinden");

// https://moodle.schule.de/course/view.php?id=1 → https://moodle.schule.de
export const moodleBasis = (link) => {
  let u;
  try { u = new URL(link); } catch { return ""; }
  const m = /^(.*?)\/(?:course|mod|webservice|pluginfile\.php)\//.exec(u.pathname);
  return u.protocol === "https:" && m && !u.username ? u.origin + m[1] : "";
};

// Pfad der Datei hinter pluginfile.php, nur für Adressen auf genau dieser Moodle. Sonst null.
export const dateiPfad = (link, basis) => {
  let u;
  try { u = new URL(link); } catch { return null; }
  if (u.username || !basis) return null;
  const voll = u.origin + u.pathname;
  if (!voll.startsWith(basis + "/")) return null;
  const m = /^\/(?:webservice\/)?pluginfile\.php(\/\d+\/.+)$/.exec(voll.slice(basis.length));
  return m ? m[1] : null;
};

export const erstelleMoodle = ({ dir, basisUrl = "", links = () => [] }) => {
  const datei = path.join(dir, "moodle-konten.json");
  let zugaenge = {};
  try { zugaenge = JSON.parse(fs.readFileSync(datei, "utf8")); } catch { /* noch keine */ }
  const sichern = () => {
    const tmp = `${datei}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(zugaenge, null, 1), { mode: 0o600 });
    fs.renameSync(tmp, datei);
  };
  const versuche = new Map();

  const basis = () => {
    if (basisUrl) return basisUrl.replace(/\/+$/, "");
    for (const l of links()) {
      const b = moodleBasis(l);
      if (b) return b;
    }
    return "";
  };

  // Keine Umleitungen: Passwort und Schlüssel gehen nur an die eingetragene Adresse.
  const hole = async (url, felder, signal) => {
    let r;
    try {
      r = await fetch(url, { method: "POST", body: new URLSearchParams(felder), redirect: "manual", signal });
    } catch {
      throw fehler(502, "Moodle ist gerade nicht erreichbar");
    }
    if (r.status >= 300 && r.status < 400) throw fehler(502, "Moodle leitet auf eine andere Adresse um. Bitte die Moodle-Adresse prüfen (MOODLE_URL)");
    return r;
  };
  const holeJson = async (url, felder) => {
    const r = await hole(url, felder, AbortSignal.timeout(FRIST));
    try { return await r.json(); } catch { throw fehler(502, `Moodle antwortet nicht wie erwartet (${r.status})`); }
  };

  // Den Zugang gibt es nur für die Moodle, für die er angelegt wurde: Ändern Admins die Links, geht er nicht woandershin.
  const zugang = (konto) => {
    const z = zugaenge[konto];
    return z && z.url === basis() ? z : null;
  };
  const trennen = (konto) => {
    if (!zugaenge[konto]) return;
    delete zugaenge[konto];
    sichern();
  };
  const status = (konto) => {
    const z = zugang(konto);
    return { url: basis(), verbunden: !!z, ...(z ? { name: z.name, seit: z.seit } : {}) };
  };

  const anmelden = async (konto, { name, passwort } = {}) => {
    const url = basis();
    if (!url) throw fehler(409, "Auf dem Server ist noch keine Moodle-Adresse bekannt. Ein Admin muss zuerst Moodle-Links hinterlegen.");
    if (typeof name !== "string" || !name.trim() || typeof passwort !== "string" || !passwort) throw fehler(400, "Moodle-Name und Passwort sind Pflicht");
    const jetzt = Date.now();
    const f = (versuche.get(konto) || []).filter((t) => jetzt - t < 15 * 60_000);
    if (f.length >= FEHLVERSUCHE) throw fehler(429, "Zu viele Fehlversuche. Warte 15 Minuten.");
    const t = await holeJson(`${url}/login/token.php`, { username: name.trim(), password: passwort, service: DIENST });
    if (!t || typeof t.token !== "string" || !t.token) {
      if (t && t.errorcode === "invalidlogin") {
        versuche.set(konto, [...f, jetzt]);
        throw fehler(403, "Moodle sagt: Name oder Passwort falsch");
      }
      throw fehler(502, `Moodle lässt die Anmeldung nicht zu${t && t.error ? `: ${String(t.error).slice(0, 300)}` : ""}`);
    }
    versuche.delete(konto);
    const info = await holeJson(`${url}/webservice/rest/server.php`, { wstoken: t.token, wsfunction: "core_webservice_get_site_info", moodlewsrestformat: "json" });
    if (!info || info.exception) throw fehler(502, `Moodle lässt den Zugang nicht zu${info && info.message ? `: ${String(info.message).slice(0, 300)}` : ""}`);
    zugaenge[konto] = { url, token: t.token, name: String(info.fullname || name.trim()).slice(0, 120), seit: new Date().toISOString() };
    sichern();
    return status(konto);
  };

  const dateiSenden = async (konto, link, res) => {
    const z = zugang(konto);
    if (!z) throw verbinden("Zum Öffnen brauchst du dein eigenes Moodle-Konto.");
    const pfad = dateiPfad(link, z.url);
    if (!pfad) throw fehler(400, "Das ist keine Datei aus eurer Moodle");
    // Frist nur bis zur Antwort, große Dateien dürfen länger laden. Bricht die App ab, endet auch der Abruf.
    const ab = new AbortController();
    const frist = setTimeout(() => ab.abort(), FRIST);
    res.on("close", () => ab.abort());
    let r;
    try { r = await hole(`${z.url}/webservice/pluginfile.php${pfad}`, { token: z.token }, ab.signal); } finally { clearTimeout(frist); }
    const typ = (r.headers.get("content-type") || "application/octet-stream").split(";")[0].trim();
    // Fehler meldet Moodle als JSON oder HTML-Seite, zum Teil mit Status 200
    if (!r.ok || (typ === "application/json" && !/\.json$/i.test(pfad)) || (typ === "text/html" && !/\.html?$/i.test(pfad))) {
      let e = {};
      try { e = JSON.parse(await r.text()) || {}; } catch { /* HTML-Fehlerseite */ }
      if (e.errorcode === "invalidtoken") {
        trennen(konto);
        throw verbinden("Dein Moodle-Zugang ist abgelaufen. Bitte neu verbinden.");
      }
      if (r.status === 404 || e.errorcode === "filenotfound") throw fehler(404, "Die Datei gibt es in Moodle nicht mehr, oder du hast keinen Zugriff auf den Kurs");
      throw fehler(502, `Moodle gibt die Datei nicht heraus${e.error ? `: ${String(e.error).slice(0, 300)}` : ` (${r.status})`}`);
    }
    // Eine komprimierte Antwort packt fetch aus, dann stimmt die Länge nicht mehr
    const laenge = !r.headers.get("content-encoding") && r.headers.get("content-length");
    res.writeHead(200, {
      "Content-Type": typ,
      "Content-Disposition": "attachment",
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, no-store",
      ...(laenge ? { "Content-Length": laenge } : {}),
    });
    // Bricht die Verbindung mittendrin ab, ist die Antwort schon begonnen: nur noch beenden
    try { await pipeline(Readable.fromWeb(r.body), res); } catch { res.destroy(); }
  };

  // Wege unter /api/lernen/moodle/…
  const behandle = async (req, res, r, k, { json, lesen }) => {
    const m = req.method;
    if (r.length !== 1) return false;
    if (r[0] === "konto") {
      if (m === "GET") return json(res, 200, status(k.id)), true;
      if (m === "POST") return json(res, 200, await anmelden(k.id, (await lesen(req)) || {})), true;
      if (m === "DELETE") return trennen(k.id), json(res, 200, status(k.id)), true;
    }
    if (r[0] === "datei" && m === "POST") return await dateiSenden(k.id, ((await lesen(req)) || {}).url, res), true;
    return false;
  };

  return { behandle, trennen };
};
