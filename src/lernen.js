// Prüfungsplaner (Lern-App): Konten, zentrale Aufgaben mit Versionen, Lernstand je Person
// und Auslieferung der Web-App. Neue Aufgaben kommen als Import-Dateien (Format im Klausurplaner-Repo,
// docs/AUFGABEN-FORMAT.md), die die App in Aufgaben umwandelt und hochlädt.
//
// Ablage <DATA_DIR>/lernen/
//   konten.json            [{ id, name, rolle: "admin"|"lernen", super?: true (nur Admins), moodle?: true, salt, hash, erstellt }]
//   tokens.json            { sha256(token): { konto, bis, seit?, zuletzt?, geraet?: { name, app, art } } }
//   aufgaben.json          { stand, aufgaben: { id: { id, version, geaendert, verborgen?, ...Inhalt } }, korrekturen: [...] }
//   bewertungen.json       { aufgabe: { konto: 1..5 } }  Sterne, freiwillig
//   meldungen.json         Meldungen-Pool: Hinweise und eingereichte Änderungen (siehe lernen-pool.js)
//   pool/<id>.json         Inhalt großer Einträge im Pool (Import-Dateien)
//   verlauf.jsonl          jede freigegebene Änderung mit altem und neuem Wert
//   kalibrierung.json      { aufgabe: { d, n, zeiten: [...] } }  anonym, ohne Konto (Schwierigkeit je Aufgabe)
//   fortschritt/<id>.json  { rev, settings, lists: { state, cards, lessons, materials, days } }
//   moodle-stellen.json    wo Material im Moodle-Kurs liegt, siehe moodle.js (Zwischenspeicher, nicht in Sicherungen)
//   moodle-konten.json     Zugänge zu Moodle je Konto, siehe moodle.js (nicht in Sicherungen)
//   mitteilungen.json      Geräte für Mitteilungen und was gesendet wurde, siehe mitteilungen/index.js (nicht in Sicherungen)
//   freunde.json           Freundschaften, Zustimmungen und Bilanz, siehe freunde/index.js
//   spiele.json            laufende Spiele, K.-o.-Runden und Tages-Challenge (nicht in Sicherungen)
//   nutzung.json           neu gewichtete Aufgaben je Tag, ohne Konto, siehe nutzung.js (nicht in Sicherungen)
//   push-schluessel.json   Schlüssel für Web Push (nicht in Sicherungen)
//   inhalte/<name>.json    von Admins gepflegte Inhalte (moodle, moodle-but: Kurs-Links je Beruf, nachschlagewerk: Einträge)
//   berufe.json            { offen: ["vt", ...] } welche Berufe alle wählen können, siehe berufe.js
//   app.html               die Web-App (GET /lernen), hochgeladen oder aus dem GitHub-Release, siehe app-update.js
//   vor-import/<zeit>/     Stand vor dem Einspielen einer Sicherung (Umzug von einem anderen Server)
//
// Anmeldung: POST /api/lernen/anmelden → Token, danach Authorization: Bearer <token>.
// Konten legt nur ein Admin an. Den ersten Admin legt der Server beim Start aus
// LERN_ADMIN_NAME und LERN_ADMIN_PASSWORT an, solange es noch kein Konto gibt.
//
// Super-Admins sind Admins, die zusätzlich Statistik und Geräte aller Nutzer und die anonyme Auswertung sehen
// (nutzung.js), Sicherungen ziehen, die Web-App von Hand hochladen und Super-Admins ernennen. Als Zusatz zur Rolle
// "admin" gespeichert, damit ältere Apps sie weiter als Admins erkennen. Gibt es keinen (erster Start mit dieser
// Version), werden es alle Admins. Einer bleibt immer.
//
// Aufgaben, Lexikon und Moodle-Links ändern nur Admins. Jede Änderung (auch die eines Admins) kommt erst in den
// Meldungen-Pool und gilt, sobald ein Admin sie freigibt. Alle anderen melden Fehler, gern mit Korrekturvorschlag.
// Korrektur einer Aufgabe: Version steigt und ein Eintrag kommt ins Korrektur-Log.
// Die App setzt den Lernstand dieser Aufgabe auf 0 und zeigt einen Hinweis.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { erstelleMoodle } from "./moodle.js";
import { erstellePool, wertGleich } from "./lernen-pool.js";
import { erstelleZitadel } from "./zitadel.js";
import { erstelleMitteilungen } from "./mitteilungen/index.js";
import { erstelleAppUpdate } from "./app-update.js";
import { erstelleSeite } from "./komprimieren.js";
import { erstelleFreunde } from "./freunde/index.js";
import { BERUFE, MOODLE_INHALTE, berufVon, istMoodle, moodleInhalt } from "./berufe.js";
import { erstelleNutzung, geraetAus, geraetAngaben } from "./nutzung.js";


const LERN_DATEIEN_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "lernen-dateien");
const LERN_DATEIEN = {
  "sw.js": ["text/javascript; charset=utf-8", { "Service-Worker-Allowed": "/lernen" }],
  "manifest.webmanifest": ["application/manifest+json; charset=utf-8"],
  "icon-192.png": ["image/png"],
  "icon-512.png": ["image/png"],
  "icon-192-but.png": ["image/png"],
  "icon-512-but.png": ["image/png"],
  "apple-touch-icon.png": ["image/png"],
};
// Symbol je Beruf: ?beruf=but liefert dieselbe App (gleiche start_url) mit anderen Bildern
const manifest = (beruf) => ({
  name: "Prüfungsplaner",
  short_name: "Prüfungsplaner",
  description: "Lern-App für die Abschlussprüfung",
  start_url: "/lernen",
  scope: "/lernen",
  display: "standalone",
  orientation: "portrait", // wirkt unter Android, iOS beachtet es nicht
  background_color: "#121212",
  theme_color: "#121212",
  lang: "de",
  icons: [
    { src: `/lernen/icon-192${beruf === "but" ? "-but" : ""}.png`, sizes: "192x192", type: "image/png", purpose: "any" },
    { src: `/lernen/icon-512${beruf === "but" ? "-but" : ""}.png`, sizes: "512x512", type: "image/png", purpose: "any" },
  ],
});

export const LISTEN = ["state", "cards", "lessons", "materials", "days"];
const TOKEN_TAGE = 90;
const ZULETZT_MS = 10 * 60_000; // so genau merkt sich der Server, wann ein Gerät zuletzt da war
const MAX_FORTSCHRITT = 15 * 1024 * 1024;
const MAX_KORREKTUREN = 1000;
const MAX_INHALT = 5 * 1024 * 1024;
const INHALTE = [...MOODLE_INHALTE, "nachschlagewerk"];
const FEHLVERSUCHE = 10; // je IP in 15 Minuten
export const SICHERUNG_FORMAT = "pruefungsplaner-sicherung";
const MAX_SICHERUNG = 200 * 1024 * 1024;
// Diese Verwaltungsfelder einer Aufgabe wandern bei einer Sicherung mit (Version, Autor, verborgen …).
const META = ["version", "geaendert", "geaendertVon", "von", "vonId", "verborgen"];

const atomar = (file, text) => {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
};
const lies = (file, leer) => {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return leer; }
};
const fehler = (status, text) => Object.assign(new Error(text), { status });
const sha = (s) => crypto.createHash("sha256").update(s).digest("hex");
const neueId = (p) => p + crypto.randomBytes(6).toString("hex");
const hashe = (passwort, salt) => crypto.scryptSync(String(passwort), salt, 64).toString("hex");
const nameOk = (n) => typeof n === "string" && /^[\p{L}\p{N}._ -]{2,40}$/u.test(n.trim());
const passwortOk = (p) => typeof p === "string" && p.length >= 8 && p.length <= 200;
// Moodle-Bereich in der App: Admins immer, alle anderen nur, wenn ein Admin sie freigeschaltet hat
const darfMoodle = (k) => k.rolle === "admin" || !!k.moodle;
const istSuper = (k) => k.rolle === "admin" && k.super === true;
const oeffentlich = (k) => ({ id: k.id, name: k.name, rolle: k.rolle, ...(istSuper(k) ? { super: true } : {}), moodle: darfMoodle(k), erstellt: k.erstellt });

// Nur diese Felder einer Aufgabe speichert der Server.
const FELDER = ["type", "lf", "topic", "q", "a", "options", "erkl", "calc", "formula", "diagram", "dd", "bild", "bildLoesung", "optionBilder", "felder", "paare", "kontext", "quelle", "check", "ergebnis", "variablen", "berechnet", "bedingung", "autor", "agent", "src", "stateId", "varianten", "niveau", "lexikon", "rechenweg", "zusatz"];
const ID = /^[\w.-]{1,80}$/;
const MAX_AUFGABE = 200_000;
const saubereAufgabe = (a) => {
  if (!a || typeof a !== "object") throw fehler(400, "Aufgabe fehlt");
  const out = {};
  for (const f of FELDER) if (a[f] !== undefined && a[f] !== null) out[f] = a[f];
  if (!["mc", "card", "open", "beschriften", "verbinden"].includes(out.type)) throw fehler(400, "Typ muss mc, card, open, beschriften oder verbinden sein");
  if (out.type === "beschriften") {
    const f = out.felder;
    if (!out.bild || !Array.isArray(f) || f.length < 2 || f.length > 12) throw fehler(400, "Beschriften braucht eine Grafik und 2 bis 12 Felder");
    out.felder = f.map((x) => {
      const n = { x: Number(x && x.x), y: Number(x && x.y), a: String((x && x.a) || "").slice(0, 60) };
      if (!(n.x >= 0 && n.x <= 100 && n.y >= 0 && n.y <= 100) || !n.a) throw fehler(400, "Feld braucht x, y (0 bis 100) und a");
      return n;
    });
    out.options = [...new Set([...out.felder.map((x) => x.a), ...(Array.isArray(out.options) ? out.options.map((o) => String(o).slice(0, 60)) : [])])].slice(0, 18);
  } else delete out.felder;
  // Verbinden: links ein Begriff (l), rechts sein Gegenstück (r). Die Lösung als Text ergibt sich aus den Paaren.
  if (out.type === "verbinden") {
    const p = (Array.isArray(out.paare) ? out.paare : []).map((x) => ({ l: String((x && x.l) || "").trim().slice(0, 200), r: String((x && x.r) || "").trim().slice(0, 120) }));
    if (p.length < 2 || p.length > 8 || p.some((x) => !x.l || !x.r)) throw fehler(400, "Verbinden braucht 2 bis 8 Paare mit l und r");
    if (new Set(p.map((x) => x.l)).size < p.length) throw fehler(400, "Links steht etwas doppelt");
    if (new Set(p.map((x) => x.r)).size < 2) throw fehler(400, "Rechts braucht es mindestens zwei verschiedene Gegenstücke");
    out.paare = p;
    out.a = p.map((x) => `${x.l} → ${x.r}`).join(" · ");
    out.options = [...new Set([...p.map((x) => x.r), ...(Array.isArray(out.options) ? out.options.map((o) => String(o).trim().slice(0, 120)).filter(Boolean) : [])])].slice(0, 10);
  } else delete out.paare;
  // Verweise ins Lexikon (App 0.8.0) und Rechenweg (App 0.8.2): nur kurze Schlüssel
  if (out.lexikon !== undefined) {
    out.lexikon = Array.isArray(out.lexikon) ? [...new Set(out.lexikon.filter((x) => typeof x === "string" && /^[\w.-]{1,80}$/.test(x)))].slice(0, 20) : [];
    if (!out.lexikon.length) delete out.lexikon;
  }
  if (out.rechenweg !== undefined && !(typeof out.rechenweg === "string" && /^[a-z0-9-]{1,40}$/.test(out.rechenweg))) delete out.rechenweg;
  if (out.zusatz !== true) delete out.zusatz; // freiwillig, nicht im Lernplan (App 0.12.0)
  if (!out.q || !out.a) throw fehler(400, "Frage und Lösung sind Pflicht");
  if (out.type === "mc" && (!Array.isArray(out.options) || out.options.length < 2)) throw fehler(400, "Multiple Choice braucht mindestens zwei Antworten");
  if (out.type === "mc") out.options[0] = String(out.a);
  // Bilder als Antworten (App 0.12.0): { Antworttext: Kennung eines Zeichens oder SVG }, sonst bleibt der Text
  if (out.optionBilder !== undefined) {
    const b = out.type === "mc" ? obj(out.optionBilder) : {};
    const ok = (x) => typeof x === "string" && (/^[a-z0-9-]{1,40}$/.test(x) || (/^<svg[\s>]/i.test(x) && !/<script|<foreignobject|\son\w+\s*=|javascript:/i.test(x)));
    out.optionBilder = Object.fromEntries((out.options || []).filter((o) => ok(b[o])).map((o) => [o, b[o]]));
    if (!Object.keys(out.optionBilder).length) delete out.optionBilder;
  }
  if (JSON.stringify(out).length > MAX_AUFGABE) throw fehler(413, "Aufgabe zu groß");
  return out;
};

// Einstellungen beim Zusammenführen (gleiche Rechnung wie src/einstellungen-mischen.js im Klausurplaner):
// Spielstand (XP, Flamme/Serie, Combo, Meilensteine) wird zusammengerechnet, Gesetztes auf dem Ziel bleibt,
// Fehlendes kommt aus der Sicherung, Objekte werden Schlüssel für Schlüssel ergänzt.
const tagKey = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const plusTage = (key, n) => {
  const [y, m, d] = key.split("-").map(Number);
  return tagKey(new Date(y, m - 1, d + n));
};
const obj = (x) => (x && typeof x === "object" && !Array.isArray(x) ? x : {});
const zahl = (x) => (typeof x === "number" && isFinite(x) ? x : 0);

// XP, die a an Tagen mehr hat als b
const mehrXp = (a, b) => Object.entries(obj(a.xpTage)).reduce((s, [t, x]) => s + Math.max(0, zahl(x) - zahl(obj(b.xpTage)[t])), 0);

// Serie: die mit dem späteren letzten Tag zählt. Schließt die eine direkt an die andere an, werden beide addiert.
function serie(z, q) {
  const lz = z.lastStreakDate || "", lq = q.lastStreakDate || "";
  if (!lz) return { streak: zahl(q.streak), lastStreakDate: q.lastStreakDate || null };
  if (!lq) return { streak: zahl(z.streak), lastStreakDate: z.lastStreakDate };
  const [spaet, frueh] = lz >= lq ? [z, q] : [q, z];
  const start = plusTage(spaet.lastStreakDate, -(Math.max(1, zahl(spaet.streak)) - 1));
  if (lz !== lq && plusTage(start, -1) === frueh.lastStreakDate) return { streak: zahl(spaet.streak) + zahl(frueh.streak), lastStreakDate: spaet.lastStreakDate };
  if (lz === lq) return { streak: Math.max(zahl(z.streak), zahl(q.streak)), lastStreakDate: lz };
  return { streak: zahl(spaet.streak), lastStreakDate: spaet.lastStreakDate };
}

function spielstandMischen(zRoh, qRoh) {
  if (!qRoh || typeof qRoh !== "object") return zRoh;
  if (!zRoh || typeof zRoh !== "object") return qRoh;
  const z = zRoh, q = qRoh;
  const xpTage = { ...obj(q.xpTage) };
  for (const [t, x] of Object.entries(obj(z.xpTage))) xpTage[t] = Math.max(zahl(x), zahl(xpTage[t]));
  const spaeter = (z.lastStreakDate || "") >= (q.lastStreakDate || "") ? z : q;
  return {
    ...q,
    ...z,
    xp: Math.max(zahl(z.xp) + mehrXp(q, z), zahl(q.xp) + mehrXp(z, q)),
    ...serie(z, q),
    combo: zahl(spaeter.combo),
    bestCombo: Math.max(zahl(z.bestCombo), zahl(q.bestCombo)),
    unlockedMilestones: { ...obj(q.unlockedMilestones), ...obj(z.unlockedMilestones) },
    pathProgress: { ...obj(q.pathProgress), ...obj(z.pathProgress) },
    xpTage,
  };
}

function einstellungenMischen(ziel, quelle) {
  const z = obj(ziel), q = obj(quelle);
  const out = { ...q, ...z };
  for (const [k, v] of Object.entries(q)) {
    if (k === "gamification") continue;
    if (v && typeof v === "object" && !Array.isArray(v) && z[k] && typeof z[k] === "object" && !Array.isArray(z[k])) out[k] = { ...v, ...z[k] };
  }
  const g = spielstandMischen(z.gamification, q.gamification);
  if (g) out.gamification = g;
  // Der Prüfungstag gehört zum Beruf: Kommt der Beruf aus der Sicherung, kommt er von dort mit
  if (q.beruf && !z.beruf) { if (q.examDay) out.examDay = q.examDay; else delete out.examDay; }
  return out;
}

export const erstelleLernen = ({ dataDir, adminName = "", adminPasswort = "", moodleUrl = "", zitadel: zitadelCfg = null, holen, mitteilungen: pushCfg = {}, freunde: freundeCfg = {}, version = "", holenUpdate, uhr }) => {
  const dir = path.join(dataDir, "lernen");
  fs.mkdirSync(path.join(dir, "fortschritt"), { recursive: true });
  fs.mkdirSync(path.join(dir, "inhalte"), { recursive: true });
  const datei = (n) => path.join(dir, n);

  let konten = lies(datei("konten.json"), []);
  let tokens = lies(datei("tokens.json"), {});
  const ab = lies(datei("aufgaben.json"), {});
  let bank = { stand: ab.stand || 0, aufgaben: ab.aufgaben || {}, korrekturen: ab.korrekturen || [] };
  const bewertungen = lies(datei("bewertungen.json"), {});
  const sichereBewertungen = () => atomar(datei("bewertungen.json"), JSON.stringify(bewertungen));
  const kalibrierung = lies(datei("kalibrierung.json"), {});
  let kalibTimer = null;
  const sichereKalibrierung = () => {
    // gebündelt schreiben: viele kleine Meldungen, Verlust weniger Sekunden ist egal
    if (kalibTimer) return;
    kalibTimer = setTimeout(() => { kalibTimer = null; atomar(datei("kalibrierung.json"), JSON.stringify(kalibrierung)); }, 2000);
    kalibTimer.unref?.();
  };
  const fehlversuche = new Map();

  const sichereKonten = () => atomar(datei("konten.json"), JSON.stringify(konten, null, 2));
  const sichereTokens = () => atomar(datei("tokens.json"), JSON.stringify(tokens));
  const sichereBank = () => atomar(datei("aufgaben.json"), JSON.stringify(bank));

  // Gibt es keinen Super-Admin, werden es alle jetzigen Admins (einmalig nach dem Update, danach bleibt immer einer)
  const superSichern = () => {
    if (konten.some(istSuper)) return;
    const l = konten.filter((k) => k.rolle === "admin");
    if (!l.length) return;
    for (const k of l) k.super = true;
    sichereKonten();
    console.log(`Lernen: Super-Admin ${l.length === 1 ? "ist" : "sind"} jetzt ${l.map((k) => `„${k.name}“`).join(", ")}`);
  };

  const kontoAnlegen = ({ name, passwort, rolle = "lernen", super: alsSuper = false }) => {
    if (!nameOk(name)) throw fehler(400, "Name: 2 bis 40 Zeichen, Buchstaben, Ziffern, Punkt, Strich, Leerzeichen");
    if (!passwortOk(passwort)) throw fehler(400, "Passwort: mindestens 8 Zeichen");
    if (!["admin", "lernen"].includes(rolle)) throw fehler(400, "Rolle muss admin oder lernen sein");
    if (konten.some((k) => k.name.toLowerCase() === name.trim().toLowerCase())) throw fehler(409, "Den Namen gibt es schon");
    const salt = crypto.randomBytes(16).toString("hex");
    const k = { id: neueId("k"), name: name.trim(), rolle, ...(rolle === "admin" && alsSuper === true ? { super: true } : {}), salt, hash: hashe(passwort, salt), erstellt: new Date().toISOString() };
    konten.push(k);
    sichereKonten();
    return k;
  };

  if (!konten.length && adminName && adminPasswort) {
    kontoAnlegen({ name: adminName, passwort: adminPasswort, rolle: "admin" });
    console.log(`Lernen: Admin-Konto „${adminName}“ angelegt`);
  }
  superSichern();

  // Abgelaufene Tokens beim Start entfernen
  const jetzt0 = Date.now();
  for (const [h, t] of Object.entries(tokens)) if (t.bis < jetzt0 || !konten.some((k) => k.id === t.konto)) delete tokens[h];
  sichereTokens();

  const pruefePasswort = (k, passwort) => {
    if (!k.hash) return false; // Konto aus Zitadel ohne eigenes Passwort
    const a = Buffer.from(hashe(passwort, k.salt), "hex");
    const b = Buffer.from(k.hash, "hex");
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  };

  const anmelden = ({ name, passwort } = {}, ip, ua) => {
    const jetzt = Date.now();
    const f = (fehlversuche.get(ip) || []).filter((t) => jetzt - t < 15 * 60_000);
    if (f.length >= FEHLVERSUCHE) throw fehler(429, "Zu viele Fehlversuche. Warte 15 Minuten.");
    const k = konten.find((x) => x.name.toLowerCase() === String(name || "").trim().toLowerCase());
    if (!k || !pruefePasswort(k, passwort || "")) {
      fehlversuche.set(ip, [...f, jetzt]);
      throw fehler(401, "Name oder Passwort falsch");
    }
    fehlversuche.delete(ip);
    return tokenFuer(k, TOKEN_TAGE, ua);
  };

  const tokenFuer = (k, tage, ua) => {
    const token = crypto.randomBytes(32).toString("base64url");
    const jetzt = new Date();
    tokens[sha(token)] = { konto: k.id, bis: jetzt.getTime() + tage * 86400_000, seit: jetzt.toISOString(), ...(ua ? { zuletzt: jetzt.toISOString(), geraet: { name: geraetAus(ua) } } : {}) };
    sichereTokens();
    return { token, konto: oeffentlich(k) };
  };

  // Anmeldung über Zitadel: Konto hängt an der festen Zitadel-Nummer (sub), nicht am Namen.
  // Neue Konten bekommen den Zitadel-Benutzernamen (bei Gleichstand mit Zusatz). Admin wird, wer in
  // ZITADEL_ADMINS steht; zurückgestuft wird dabei nie (das geht in der App unter Verwaltung).
  const zitadelKonto = ({ sub, name, admin, tage }) => {
    let k = konten.find((x) => x.zitadel === sub);
    if (!k) {
      const basis = (String(name).replace(/[^\p{L}\p{N}._ -]/gu, "").trim().slice(0, 32) || "Konto").padEnd(2, "_");
      let n = basis;
      for (let i = 2; konten.some((x) => x.name.toLowerCase() === n.toLowerCase()); i++) n = `${basis} ${i}`;
      k = { id: neueId("k"), name: n, rolle: admin ? "admin" : "lernen", zitadel: sub, erstellt: new Date().toISOString() };
      konten.push(k);
      sichereKonten();
      console.log(`Lernen: Konto „${n}“ über Zitadel angelegt`);
    } else if (admin && k.rolle !== "admin") {
      k.rolle = "admin";
      sichereKonten();
    }
    superSichern(); // der allererste Admin
    return tokenFuer(k, tage);
  };
  const zitadel = zitadelCfg ? erstelleZitadel(zitadelCfg, { zitadelKonto, ...(holen ? { holen } : {}) }) : null;

  const kontoAus = (req) => {
    const t = (req.headers.authorization || "").replace(/^Bearer /, "");
    const e = t && tokens[sha(t)];
    if (!e || e.bis < Date.now()) return null;
    const k = konten.find((x) => x.id === e.konto) || null;
    // Für die Geräteliste: Gerät und letzter Zugriff. Geschrieben wird höchstens alle zehn Minuten.
    if (k && !(Date.now() - new Date(e.zuletzt || 0).getTime() < ZULETZT_MS)) {
      e.zuletzt = new Date().toISOString();
      if (!e.geraet) e.geraet = { name: geraetAus(req.headers["user-agent"]) };
      sichereTokens();
    }
    return k;
  };
  // Die App schickt beim Start Gerät, Version und Art mit (/ich?geraet=…&app=…&art=…)
  const geraetMerken = (req, q) => {
    const e = tokens[sha((req.headers.authorization || "").replace(/^Bearer /, ""))];
    const neu = { ...e.geraet, ...geraetAngaben(q) };
    if (JSON.stringify(neu) === JSON.stringify(e.geraet)) return;
    e.geraet = neu;
    sichereTokens();
  };
  const anmeldungen = (id) => Object.values(tokens).filter((t) => t.konto === id && t.bis > Date.now())
    .map((t) => ({ name: "Noch nicht wieder gesehen", ...t.geraet, seit: t.seit || null, zuletzt: t.zuletzt || null }))
    .sort((a, b) => String(b.zuletzt || "").localeCompare(String(a.zuletzt || "")));

  // ---- Aufgaben ----
  // Sterne: Durchschnitt und Anzahl an jeder Aufgabe, eigene Sterne getrennt
  const aufgabenListe = () => Object.values(bank.aufgaben).map((a) => {
    const b = Object.values(bewertungen[a.id] || {});
    const out = b.length ? { ...a, sterne: Math.round((b.reduce((x, y) => x + y, 0) / b.length) * 100) / 100, bewertungen: b.length } : a;
    return mitKalibrierung(out);
  });
  // Ab 5 Antworten liefert der Server die gemessene Schwierigkeit (Elo) und Zielzeit (Median richtiger Antworten).
  const mitKalibrierung = (a) => {
    const c = kalibrierung[a.id];
    if (!c || c.n < 5) return a;
    const z = [...c.zeiten].sort((x, y) => x - y);
    return { ...a, schwierigkeit: Math.round(c.d), antworten: c.n, ...(z.length >= 3 ? { zielzeit: z[Math.floor(z.length / 2)] } : {}) };
  };

  // Anonyme Kalibrierung (Recherche: multivariates Elo, abklingendes K je Aufgabe).
  // Je Antwort: aufgabe, q (Qualität 0..1), sek, elo (Stand der Person), start (geschätzte Startschwierigkeit).
  // Gespeichert wird nur je Aufgabe, nie wer geantwortet hat.
  const kalibrieren = (liste) => {
    if (!Array.isArray(liste)) throw fehler(400, "antworten muss eine Liste sein");
    if (liste.length > 500) throw fehler(413, "Höchstens 500 Antworten je Anfrage");
    let n = 0;
    for (const e of liste) {
      if (!e || typeof e.aufgabe !== "string" || !bank.aufgaben[e.aufgabe]) continue;
      const q = Number(e.q), elo = Number(e.elo), sek = Number(e.sek), start = Number(e.start);
      if (!(q >= 0 && q <= 1) || !(elo >= 300 && elo <= 2500)) continue;
      const c = (kalibrierung[e.aufgabe] = kalibrierung[e.aufgabe] || { d: start >= 300 && start <= 2500 ? start : 1000, n: 0, zeiten: [] });
      const k = c.n < 10 ? 32 : c.n < 30 ? 16 : 4;
      const erwartet = 1 / (1 + 10 ** ((c.d - elo) / 400));
      const alt = c.d;
      c.d = Math.round((c.d - k * (q - erwartet)) * 10) / 10;
      nutzung.gewichtet(e.aufgabe, c.d - alt);
      c.n++;
      if (q >= 0.6 && sek > 0 && sek <= 900) c.zeiten = [...c.zeiten, Math.round(sek)].slice(-31);
      n++;
    }
    if (n) sichereKalibrierung();
    return { ok: true, uebernommen: n };
  };
  const meineSterne = (k) => Object.fromEntries(Object.entries(bewertungen).filter(([, b]) => b[k.id]).map(([id, b]) => [id, b[k.id]]));
  const bewerten = (id, sterne, k) => {
    if (!bank.aufgaben[id]) throw fehler(404, "Aufgabe nicht gefunden");
    const n = Number(sterne);
    if (!(Number.isInteger(n) && n >= 0 && n <= 5)) throw fehler(400, "Sterne: 1 bis 5, 0 nimmt die Bewertung zurück");
    const b = (bewertungen[id] = bewertungen[id] || {});
    if (n) b[k.id] = n; else delete b[k.id];
    if (!Object.keys(b).length) delete bewertungen[id];
    bank.stand++;
    sichereBewertungen();
    sichereBank();
    return aufgabenListe().find((a) => a.id === id);
  };
  const gleich = (a, b, felder = FELDER) => felder.every((f) => wertGleich(a[f], b[f]));
  // Nur Grafik, Quelle oder Verweise geändert? Das ist keine inhaltliche Korrektur: neue Fassung für alle, Lernstand bleibt.
  const OHNE_INHALT = ["bild", "bildLoesung", "diagram", "dd", "optionBilder", "quelle", "lexikon", "rechenweg", "niveau", "zusatz"];
  // Wird aus einer Karte eine offene Frage (gleiche Frage und Antwort, man tippt die Antwort jetzt ein), bleibt der Lernstand auch.
  const karteWirdOffen = (a, b) => a.type === "card" && b.type === "open";
  const nurNebenbei = (a, b) => gleich(a, b, FELDER.filter((f) => !OHNE_INHALT.includes(f) && !(f === "type" && karteWirdOffen(a, b))));
  const logKorrektur = (a, notiz, k) => {
    bank.korrekturen.push({ id: a.id, version: a.version, zeit: new Date().toISOString(), notiz: String(notiz || "").slice(0, 300), von: k.name, q: String(a.q).slice(0, 200) });
    if (bank.korrekturen.length > MAX_KORREKTUREN) bank.korrekturen = bank.korrekturen.slice(-MAX_KORREKTUREN);
  };

  // ---- Inhalte: Moodle-Links und Lexikon-Einträge ----
  const inhaltDatei = (name) => path.join(dir, "inhalte", `${name}.json`);

  // ---- Moodle-Konten und Dateien (moodle.js) ----
  // Adressen, aus denen sich die Moodle der Schule ergibt: Kurs-Links zuerst, dann Quellen der Aufgaben
  const moodleLinks = function* () {
    for (const name of MOODLE_INHALTE) {
      const i = lies(inhaltDatei(name), {}).inhalt || {};
      for (const teil of [i.faecher, i.themen]) for (const liste of Object.values(teil || {})) for (const l of Array.isArray(liste) ? liste : []) yield l && l.url;
    }
    for (const a of Object.values(bank.aufgaben)) for (const l of String(a.quelle || "").match(/https:\/\/[^\s<>"]+/g) || []) if (/moodle|\/pluginfile\.php\//i.test(a.quelle)) yield l;
  };
  // Kurse aus dem Verzeichnis und den Kurs-Links zum Beruf der Person: „…/course/view.php?id=12“ → 12
  const moodleKurse = (id) => {
    const i = lies(inhaltDatei(moodleInhalt(berufVonKonto(id))), {}).inhalt || {};
    return [...Object.values(i.kurse || {}), ...[i.faecher, i.themen].flatMap((t) => Object.values(t || {})).flat()]
      .map((l) => (/\/course\/view\.php\?(?:.*&)?id=(\d+)/.exec((l && l.url) || "") || [])[1]).filter(Boolean);
  };
  const moodle = erstelleMoodle({ dir, basisUrl: moodleUrl, links: moodleLinks, kurse: moodleKurse });
  const inhaltLesen = (name) => lies(inhaltDatei(name), null);
  const inhaltText = (inhalt, k) => {
    if (!inhalt || typeof inhalt !== "object" || Array.isArray(inhalt)) throw fehler(400, "inhalt muss ein Objekt sein");
    const text = JSON.stringify({ inhalt, geaendert: new Date().toISOString(), von: k ? k.name : "" });
    if (Buffer.byteLength(text) > MAX_INHALT) throw fehler(413, "Inhalt zu groß");
    return text;
  };
  // Stempel für /stand: Die App lädt Lexikon und Moodle-Links neu, sobald er sich ändert
  const stempel = () => INHALTE.map((n) => (inhaltLesen(n) || {}).geaendert || "").join("|");
  let inhaltStand = stempel();
  const inhaltSchreiben = (name, inhalt, k) => { atomar(inhaltDatei(name), inhaltText(inhalt, k)); inhaltStand = stempel(); };

  const pool = erstellePool({
    dir, lies, atomar, fehler, neueId, ID, FELDER, saubereAufgabe, nurNebenbei, bank: () => bank, sichereBank, logKorrektur,
    kalibrierungWeg: (id) => { delete kalibrierung[id]; sichereKalibrierung(); },
    inhaltLesen, inhaltSchreiben, inhaltPruefen: (i) => inhaltText(i),
  });

  // ---- Lernstand ----
  const fortschrittDatei = (id) => path.join(dir, "fortschritt", `${id}.json`);
  const cache = new Map();
  const fortschritt = (id) => {
    if (!cache.has(id)) {
      const f = lies(fortschrittDatei(id), null);
      cache.set(id, { rev: f?.rev || 0, settings: f?.settings || {}, lists: Object.fromEntries(LISTEN.map((l) => [l, f?.lists?.[l] || {}])) });
    }
    return cache.get(id);
  };
  const fortschrittAendern = (id, { aenderungen = [], settings } = {}) => {
    if (!Array.isArray(aenderungen)) throw fehler(400, "aenderungen muss eine Liste sein");
    const f = fortschritt(id);
    for (const c of aenderungen) {
      if (!c || !LISTEN.includes(c.liste) || typeof c.id !== "string" || !c.id) throw fehler(400, "Ungültige Änderung");
      if (c.wert === null || c.wert === undefined) delete f.lists[c.liste][c.id];
      else f.lists[c.liste][c.id] = { ...c.wert, id: c.id };
    }
    if (settings && typeof settings === "object") f.settings = settings;
    const text = JSON.stringify(f);
    if (text.length > MAX_FORTSCHRITT) { cache.delete(id); throw fehler(413, "Speicher voll: lösche altes Material"); }
    f.rev++;
    atomar(fortschrittDatei(id), JSON.stringify(f));
    try { freunde.gelernt(id); } catch (e) { console.warn(`Freunde: ${e.message}`); }
    return f.rev;
  };

  // ---- Berufe ----
  // Die Fachkraft für Veranstaltungstechnik ist immer offen. Weitere Berufe sehen zuerst nur Admins, bis einer sie für alle öffnet.
  let offen = lies(datei("berufe.json"), {}).offen;
  const offeneBerufe = () => BERUFE.filter((b) => b === "vt" || (Array.isArray(offen) && offen.includes(b)));
  const berufeOeffnen = (liste) => {
    if (!Array.isArray(liste) || liste.some((b) => !BERUFE.includes(b))) throw fehler(400, "Unbekannter Beruf");
    offen = liste;
    atomar(datei("berufe.json"), JSON.stringify({ offen: offeneBerufe() }));
    return { berufe: offeneBerufe() };
  };
  const darfBeruf = (id, b) => offeneBerufe().includes(b) || (konten.find((x) => x.id === id) || {}).rolle === "admin";
  function berufVonKonto(id) {
    const b = berufVon(fortschritt(id));
    return darfBeruf(id, b) ? b : "vt";
  }

  // ---- Mitteilungen (Push) ----
  const mitteilungen = erstelleMitteilungen({
    dir,
    lernstand: (id) => fortschritt(id),
    aufgaben: () => bank.aufgaben,
    konto: (id) => konten.find((x) => x.id === id) || null,
    zusatz: (id) => freunde.zusatz(id),
    ...pushCfg,
  });

  // ---- Freunde, Scoreboard und Spiele ----
  const freunde = erstelleFreunde({
    dir,
    konten: () => konten,
    lernstand: (id) => fortschritt(id),
    aufgaben: () => bank.aufgaben,
    beruf: berufVonKonto,
    darfBeruf,
    schwierigkeit: (id) => (kalibrierung[id] && kalibrierung[id].n >= 5 ? kalibrierung[id].d : undefined),
    melde: (inhalt, id, werte) => { mitteilungen.ausloesen(inhalt, id, { werte }).catch((e) => console.warn(`Mitteilungen: ${e.message}`)); },
    ...freundeCfg,
  });
  mitteilungen.start();

  // ---- Nutzer und Nutzung, nur für Super-Admins ----
  const nutzung = erstelleNutzung({
    dir,
    konten: () => konten,
    lernstand: (id) => fortschritt(id),
    aufgaben: () => bank.aufgaben,
    sterne: (id) => Object.values(bewertungen).map((b) => b[id]).filter(Boolean),
    anmeldungen,
    mitteilungen: (id) => mitteilungen.geraeteVon(id).map(({ name, zuletzt }) => ({ name, zuletzt })),
    ...(uhr ? { uhr } : {}),
  });

  // ---- Web-App aus den GitHub-Releases aktualisieren ----
  const appUpdate = erstelleAppUpdate({ datei: datei("app.html"), serverVersion: version, ...(holenUpdate ? { holen: holenUpdate } : {}) });

  // ---- Sicherung: alles vom Prüfungsplaner, um auf einen anderen Server umzuziehen ----
  // Enthält Konten mit Passwort-Hashes (alle melden sich danach mit ihrem alten Passwort an),
  // aber keine Tokens und nicht die Web-App selbst.
  const sicherungErstellen = (k) => {
    const fort = {};
    for (const kt of konten) {
      const f = cache.get(kt.id) || lies(fortschrittDatei(kt.id), null);
      if (f) fort[kt.id] = f;
    }
    const inhalte = {};
    for (const name of INHALTE) { const i = lies(inhaltDatei(name), null); if (i && i.inhalt) inhalte[name] = i; }
    return {
      format: SICHERUNG_FORMAT, version: 1, erstellt: new Date().toISOString(), von: k.name,
      konten, aufgaben: bank, bewertungen, ...pool.sichere(), kalibrierung, inhalte, fortschritt: fort, freunde: freunde.sichere(), berufe: offeneBerufe(),
    };
  };

  const pruefeSicherung = (s) => {
    if (!s || typeof s !== "object" || s.format !== SICHERUNG_FORMAT) throw fehler(400, "Das ist keine Sicherung vom Prüfungsplaner");
    if (s.version !== 1) throw fehler(400, `Sicherung Version ${s.version} kennt dieser Server nicht`);
    if (!Array.isArray(s.konten) || !s.konten.length) throw fehler(400, "Die Sicherung enthält keine Konten");
    const ids = new Set(), namen = new Set();
    const neueKonten = s.konten.map((x) => {
      if (!x || typeof x.id !== "string" || !ID.test(x.id) || !nameOk(x.name) || !["admin", "lernen"].includes(x.rolle)
        || (x.hash !== undefined && (typeof x.salt !== "string" || !/^[0-9a-f]{16,128}$/.test(x.salt) || typeof x.hash !== "string" || !/^[0-9a-f]{128}$/.test(x.hash)))) {
        throw fehler(400, `Konto ${x && x.name ? `„${x.name}“` : ""} in der Sicherung ist ungültig`);
      }
      const n = x.name.trim().toLowerCase();
      if (ids.has(x.id) || namen.has(n)) throw fehler(400, `Konto „${x.name}“ steht doppelt in der Sicherung`);
      ids.add(x.id); namen.add(n);
      // Ohne Hash: Teil-Sicherung aus einer älteren Server-Version (dort lassen sich Passwörter nicht auslesen)
      return { id: x.id, name: x.name.trim(), rolle: x.rolle, ...(x.rolle === "admin" && x.super === true ? { super: true } : {}), ...(x.moodle === true ? { moodle: true } : {}), ...(typeof x.zitadel === "string" && /^[0-9A-Za-z_-]{1,64}$/.test(x.zitadel) ? { zitadel: x.zitadel } : {}), ...(x.hash ? { salt: x.salt, hash: x.hash } : {}), erstellt: String(x.erstellt || new Date().toISOString()) };
    });

    const roh = s.aufgaben && typeof s.aufgaben === "object" ? s.aufgaben : {};
    const aufgaben = {}, fehlerhaft = [];
    for (const [id, a] of Object.entries(roh.aufgaben && typeof roh.aufgaben === "object" ? roh.aufgaben : {})) {
      if (!ID.test(id)) { fehlerhaft.push(id); continue; }
      try {
        const sauber = saubereAufgabe(a);
        const meta = {};
        for (const f of META) if (a[f] !== undefined && a[f] !== null) meta[f] = a[f];
        meta.version = Number.isInteger(meta.version) && meta.version > 0 ? meta.version : 1;
        aufgaben[id] = { ...sauber, id, ...meta };
      } catch { fehlerhaft.push(id); }
    }
    const neueBank = {
      stand: (Number.isInteger(roh.stand) ? roh.stand : 0) + 1,
      aufgaben,
      korrekturen: Array.isArray(roh.korrekturen) ? roh.korrekturen.filter((x) => x && typeof x === "object").slice(-MAX_KORREKTUREN) : [],
    };

    const neueBewertungen = {};
    for (const [id, b] of Object.entries(s.bewertungen && typeof s.bewertungen === "object" ? s.bewertungen : {})) {
      if (!aufgaben[id] || !b || typeof b !== "object") continue;
      const gut = Object.entries(b).filter(([kid, n]) => ids.has(kid) && Number.isInteger(n) && n >= 1 && n <= 5);
      if (gut.length) neueBewertungen[id] = Object.fromEntries(gut);
    }
    const neueKalibrierung = {};
    for (const [id, c] of Object.entries(s.kalibrierung && typeof s.kalibrierung === "object" ? s.kalibrierung : {})) {
      if (!aufgaben[id] || !c || !Number.isFinite(c.d) || !Number.isInteger(c.n)) continue;
      neueKalibrierung[id] = { d: c.d, n: c.n, zeiten: Array.isArray(c.zeiten) ? c.zeiten.filter(Number.isFinite).slice(-31) : [] };
    }
    const neueInhalte = {};
    for (const name of INHALTE) {
      const i = s.inhalte && s.inhalte[name];
      if (i && i.inhalt && typeof i.inhalt === "object" && !Array.isArray(i.inhalt)) neueInhalte[name] = i;
    }
    const neuerFortschritt = {};
    for (const [kid, f] of Object.entries(s.fortschritt && typeof s.fortschritt === "object" ? s.fortschritt : {})) {
      if (!ids.has(kid) || !f || typeof f !== "object") continue;
      neuerFortschritt[kid] = {
        rev: (Number.isInteger(f.rev) ? f.rev : 0) + 1,
        settings: f.settings && typeof f.settings === "object" ? f.settings : {},
        lists: Object.fromEntries(LISTEN.map((l) => [l, f.lists && f.lists[l] && typeof f.lists[l] === "object" ? f.lists[l] : {}])),
      };
    }
    return { konten: neueKonten, bank: neueBank, bewertungen: neueBewertungen, kalibrierung: neueKalibrierung, pool: pool.pruefe(s), inhalte: neueInhalte, fortschritt: neuerFortschritt, fehlerhaft };
  };

  // Zusammenführen: Jedes Konto der Sicherung wird einem Konto hier zugeordnet ("<konto-id>"),
  // neu angelegt ("neu", behält sein Passwort) oder ausgelassen ("aus"). Ohne Angabe gilt der Vorschlag:
  // gleicher Name → dieses Konto, sonst neu. Hier vorhandene Konten, Passwörter und Anmeldungen bleiben.
  const vorschlag = (q) => {
    const z = konten.find((x) => x.name.toLowerCase() === q.name.toLowerCase());
    return z ? z.id : "neu";
  };
  const spaeter = (x, y) => String((x && x.last) || (x && x.created) || "") > String((y && y.last) || (y && y.created) || "");
  // Lernstand: je Aufgabe gilt die zuletzt geübte Fassung, Tageszähler nehmen den größeren Wert,
  // eigene Karten, Lektionen und Material kommen dazu. Mehrfaches Einspielen ändert nichts weiter.
  const fortschrittMischen = (ziel, quelle) => {
    const lists = {};
    for (const l of LISTEN) {
      const z = { ...ziel.lists[l] }, q = quelle.lists[l] || {};
      for (const [id, w] of Object.entries(q)) {
        if (!w || typeof w !== "object") continue;
        if (!z[id]) z[id] = w;
        else if (l === "days") z[id] = Object.fromEntries([...new Set([...Object.keys(z[id]), ...Object.keys(w)])].map((f) => [f, typeof w[f] === "number" && typeof z[id][f] === "number" ? Math.max(w[f], z[id][f]) : z[id][f] ?? w[f]]));
        else if (l === "state" && spaeter(w, z[id])) z[id] = w;
      }
      lists[l] = z;
    }
    return { rev: Math.max(ziel.rev, quelle.rev) + 1, settings: einstellungenMischen(ziel.settings, quelle.settings), lists };
  };

  const zusammenfuehren = (s, zuordnung = {}, { inhalteUebernehmen = false, schreiben = false, k } = {}) => {
    const neu = pruefeSicherung(s);
    if (!zuordnung || typeof zuordnung !== "object") zuordnung = {};
    const map = {}, neueKonten = [], bericht = { konten: { neu: 0, zusammengefuehrt: 0, ausgelassen: 0 }, aufgaben: { neu: 0, aktualisiert: 0, vorhanden: 0 }, lernstaende: 0, meldungen: 0, inhalte: [], fehlerhaft: neu.fehlerhaft, ohnePasswort: [] };
    const vergeben = new Set(konten.map((x) => x.name.toLowerCase()));
    const ids = new Set(konten.map((x) => x.id));
    for (const q of neu.konten) {
      // "neu" oder { passwort }: neu anlegen, mit eigenem Start-Passwort statt dem aus der Sicherung
      const roh = zuordnung[q.id] ?? vorschlag(q);
      const startPw = roh && typeof roh === "object" ? roh.passwort : undefined;
      const z = roh && typeof roh === "object" ? "neu" : roh;
      if (z === "aus") { map[q.id] = null; bericht.konten.ausgelassen++; continue; }
      if (z === "neu") {
        if (vergeben.has(q.name.toLowerCase())) throw fehler(409, `Den Namen „${q.name}“ gibt es hier schon. Ordne das Konto zu oder lass es aus.`);
        vergeben.add(q.name.toLowerCase());
        const id = ids.has(q.id) ? neueId("k") : q.id;
        ids.add(id);
        const konto = { ...q, id };
        if (startPw !== undefined) {
          if (!passwortOk(startPw)) throw fehler(400, `Start-Passwort für „${q.name}“: mindestens 8 Zeichen`);
          konto.salt = crypto.randomBytes(16).toString("hex");
          konto.hash = hashe(startPw, konto.salt);
        } else if (!konto.hash) {
          if (schreiben) throw fehler(400, `„${q.name}“ hat in der Sicherung kein Passwort. Gib ein Start-Passwort an.`);
          bericht.ohnePasswort.push(q.name);
        }
        neueKonten.push(konto);
        map[q.id] = id;
        bericht.konten.neu++;
        continue;
      }
      if (!konten.some((x) => x.id === z)) throw fehler(400, `Zuordnung für „${q.name}“: Konto gibt es hier nicht`);
      map[q.id] = z;
      bericht.konten.zusammengefuehrt++;
    }

    const aufgaben = { ...bank.aufgaben }, kalib = { ...kalibrierung }, uebernommen = new Set();
    for (const [id, a] of Object.entries(neu.bank.aufgaben)) {
      const q = { ...a };
      if (q.vonId) { if (map[q.vonId]) q.vonId = map[q.vonId]; else delete q.vonId; }
      const alt = aufgaben[id];
      if (!alt) bericht.aufgaben.neu++;
      else if (q.version > alt.version) bericht.aufgaben.aktualisiert++;
      else { bericht.aufgaben.vorhanden++; continue; }
      aufgaben[id] = q;
      uebernommen.add(id);
      if (neu.kalibrierung[id]) kalib[id] = neu.kalibrierung[id]; else delete kalib[id];
    }
    const schonKorr = new Set(bank.korrekturen.map((x) => `${x.id}|${x.version}|${x.zeit}`));
    const korrekturen = [...bank.korrekturen, ...neu.bank.korrekturen.filter((x) => !schonKorr.has(`${x.id}|${x.version}|${x.zeit}`))]
      .sort((x, y) => String(x.zeit || "").localeCompare(String(y.zeit || ""))).slice(-MAX_KORREKTUREN);

    const bew = JSON.parse(JSON.stringify(bewertungen));
    for (const [id, b] of Object.entries(neu.bewertungen)) {
      if (!aufgaben[id]) continue;
      for (const [qk, n] of Object.entries(b)) {
        const zk = map[qk];
        if (!zk) continue;
        const e = (bew[id] = bew[id] || {});
        if (!e[zk]) e[zk] = n;
      }
    }

    bericht.meldungen = pool.neueMeldungen(neu.pool).length;

    const inhalte = {};
    for (const name of INHALTE) {
      if (!neu.inhalte[name]) continue;
      if (inhalteUebernehmen || !lies(inhaltDatei(name), null)) { inhalte[name] = neu.inhalte[name]; bericht.inhalte.push(name); }
    }

    const fort = {};
    for (const [qk, f] of Object.entries(neu.fortschritt)) {
      const zk = map[qk];
      if (!zk) continue;
      const basis = fort[zk] || (neueKonten.some((x) => x.id === zk) ? { rev: 0, settings: {}, lists: Object.fromEntries(LISTEN.map((l) => [l, {}])) } : fortschritt(zk));
      fort[zk] = fortschrittMischen(basis, f);
    }
    bericht.lernstaende = Object.keys(fort).length;
    if (!schreiben) return bericht;

    // Vorher den Stand sichern, dann alles schreiben
    const zeit = new Date().toISOString().replace(/[:.]/g, "-");
    const alt = path.join(dir, "vor-import", zeit);
    fs.mkdirSync(alt, { recursive: true });
    for (const n of ["konten.json", "aufgaben.json", "bewertungen.json", "meldungen.json", "kalibrierung.json", "verlauf.jsonl", "pool", "inhalte", "fortschritt", "freunde.json"]) {
      if (fs.existsSync(datei(n))) fs.cpSync(datei(n), path.join(alt, n), { recursive: true });
    }
    konten = [...konten, ...neueKonten];
    bank = { stand: bank.stand + 1, aufgaben, korrekturen };
    for (const id of Object.keys(bewertungen)) delete bewertungen[id];
    Object.assign(bewertungen, bew);
    for (const id of Object.keys(kalibrierung)) delete kalibrierung[id];
    Object.assign(kalibrierung, kalib);
    for (const [kid, f] of Object.entries(fort)) { cache.set(kid, f); atomar(fortschrittDatei(kid), JSON.stringify(f)); }
    for (const [name, i] of Object.entries(inhalte)) atomar(inhaltDatei(name), JSON.stringify(i));
    inhaltStand = stempel();
    pool.zusammenfuehren(neu.pool, map);
    sichereKonten(); sichereBank(); sichereBewertungen();
    freunde.zusammenfuehren(s.freunde, map);
    // Offene Berufe bleiben offen, sonst stünden Leute nach dem Umzug wieder bei der Veranstaltungstechnik
    if (Array.isArray(s.berufe)) berufeOeffnen(BERUFE.filter((b) => s.berufe.includes(b) || offeneBerufe().includes(b)));
    atomar(datei("kalibrierung.json"), JSON.stringify(kalibrierung));
    console.log(`Lernen: Sicherung von „${s.von || "?"}“ zusammengeführt durch ${k ? k.name : "?"}, alter Stand in vor-import/${zeit}`);
    return { ok: true, ...bericht, alterStand: `vor-import/${zeit}` };
  };

  // Vorab-Check: Konten der Sicherung mit Vorschlag, Konten hier und was beim Einspielen passieren würde
  const sicherungPruefen = (s, zuordnung, opts) => {
    const neu = pruefeSicherung(s);
    return {
      quelle: { von: s.von || "", erstellt: s.erstellt || "" },
      konten: neu.konten.map((q) => ({ id: q.id, name: q.name, rolle: q.rolle, vorschlag: vorschlag(q), lernstand: !!neu.fortschritt[q.id], passwort: !!q.hash })),
      hier: konten.map(oeffentlich),
      bericht: zusammenfuehren(s, zuordnung, opts),
    };
  };

  // ---- HTTP ----
  const admin = (k) => { if (k.rolle !== "admin") throw fehler(403, "Nur für Admins"); };
  const superAdmin = (k) => { if (!istSuper(k)) throw fehler(403, "Nur für Super-Admins"); };

  // Mit Zitadel: Anmelde-Skript direkt hinter <head>
  const appSeite = erstelleSeite(datei("app.html"), (html) => (zitadel ? html.replace(/<head[^>]*>/i, (h) => h + zitadel.kopf) : html));

  // ---- Auskunft und Löschen eines Kontos ----
  const auskunft = (k) => {
    const f = fortschritt(k.id);
    const { meldungen, verlauf } = pool.auskunft(k);
    return {
      stand: new Date().toISOString(),
      konto: { ...oeffentlich(k), anmeldung: [...(k.hash ? ["Name und Passwort"] : []), ...(k.zitadel ? ["Anmeldedienst"] : [])], ...(k.zitadel ? { anmeldedienstNummer: k.zitadel } : {}) },
      anmeldungen: anmeldungen(k.id),
      lernstand: { einstellungen: f.settings, ...f.lists },
      sterne: meineSterne(k),
      meldungen,
      aenderungen: verlauf,
      freunde: freunde.auskunft(k.id),
      moodle: moodle.auskunft(k.id),
      mitteilungen: mitteilungen.geraeteVon(k.id),
    };
  };
  const GELOESCHT = "Gelöschtes Konto";
  const kontoLoeschen = (z) => {
    konten = konten.filter((x) => x.id !== z.id);
    for (const [h, t] of Object.entries(tokens)) if (t.konto === z.id) delete tokens[h];
    cache.delete(z.id);
    for (const [id, b] of Object.entries(bewertungen)) { delete b[z.id]; if (!Object.keys(b).length) delete bewertungen[id]; }
    sichereBewertungen();
    fs.rmSync(fortschrittDatei(z.id), { force: true });
    moodle.trennen(z.id);
    mitteilungen.kontoEntfernen(z.id);
    freunde.kontoEntfernen(z.id);
    // Aufgaben, Meldungen und Verlauf bleiben, der Name darin nicht
    pool.kontoEntfernen(z, GELOESCHT);
    for (const a of Object.values(bank.aufgaben)) {
      if (a.vonId ? a.vonId === z.id : a.von === z.name) { a.von = GELOESCHT; delete a.vonId; }
      if (a.geaendertVon === z.name) a.geaendertVon = GELOESCHT;
    }
    for (const x of bank.korrekturen) if (x.von === z.name) x.von = GELOESCHT;
    sichereBank();
    sichereKonten(); sichereTokens();
  };
  const selbstLoeschen = (k, { passwort, name } = {}, ip) => {
    if (k.rolle === "admin" && konten.filter((x) => x.rolle === "admin").length < 2) throw fehler(409, "Du bist der letzte Admin. Mach zuerst jemand anderen zum Admin.");
    if (istSuper(k) && konten.filter(istSuper).length < 2) throw fehler(409, "Du bist der letzte Super-Admin. Mach zuerst jemand anderen zum Super-Admin.");
    if (k.hash) {
      const jetzt = Date.now();
      const f = (fehlversuche.get(ip) || []).filter((t) => jetzt - t < 15 * 60_000);
      if (f.length >= FEHLVERSUCHE) throw fehler(429, "Zu viele Fehlversuche. Warte 15 Minuten.");
      if (!pruefePasswort(k, typeof passwort === "string" ? passwort : "")) {
        fehlversuche.set(ip, [...f, jetzt]);
        throw fehler(403, "Das Passwort stimmt nicht");
      }
    } else if (String(name || "").trim().toLowerCase() !== k.name.toLowerCase()) throw fehler(403, "Der Name stimmt nicht");
    kontoLoeschen(k);
  };

  const behandle = async (req, res, url, p, { json, lesen, ip }) => {
    if (zitadel && (await zitadel.behandle(req, res, url, p, { json, lesen }))) return true;
    // Dateien für die installierbare Web-App: Service Worker (offline), Manifest, Symbole mit Antje
    if (p[0] === "lernen" && p.length === 2 && req.method === "GET" && LERN_DATEIEN[p[1]]) {
      const [typ, extra] = LERN_DATEIEN[p[1]];
      if (p[1] === "manifest.webmanifest") {
        res.writeHead(200, { "Content-Type": typ, "Cache-Control": "no-cache" });
        res.end(JSON.stringify(manifest(url.searchParams.get("beruf"))));
        return true;
      }
      res.writeHead(200, { "Content-Type": typ, "Cache-Control": "no-cache", ...extra });
      fs.createReadStream(path.join(LERN_DATEIEN_DIR, p[1])).pipe(res);
      return true;
    }
    if (p[0] === "lernen" && p.length === 1 && req.method === "GET") {
      const f = datei("app.html");
      if (!fs.existsSync(f)) {
        res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Die Prüfungsplaner-App ist noch nicht auf dem Server. Ein Admin kann sie in der App unter Verwaltung hochladen oder app.html nach DATA_DIR/lernen/ kopieren.");
        return true;
      }
      await appSeite(req, res);
      return true;
    }
    if (p[0] !== "api" || p[1] !== "lernen") return false;
    const r = p.slice(2);
    const m = req.method;

    if (r[0] === "anmelden" && m === "POST") return json(res, 200, anmelden((await lesen(req)) || {}, ip, req.headers["user-agent"])), true;

    const k = kontoAus(req);
    if (!k) return json(res, 401, { error: "Bitte anmelden" }), true;

    if (r[0] === "abmelden" && m === "POST") {
      // Das Gerät dieser Sitzung meldet sich bei den Mitteilungen ab (die App schickt seine Nummer mit)
      const g = ((await lesen(req)) || {}).geraet;
      if (typeof g === "string") { try { mitteilungen.geraetEntfernen(k.id, g); } catch { /* schon weg */ } }
      delete tokens[sha((req.headers.authorization || "").replace(/^Bearer /, ""))];
      sichereTokens();
      return json(res, 200, { ok: true }), true;
    }
    // Auskunft über die eigenen Daten und das eigene Konto löschen
    if (r[0] === "ich" && r[1] === "daten" && m === "GET") return json(res, 200, auskunft(k)), true;
    if (r[0] === "ich" && r.length === 1 && m === "DELETE") {
      selbstLoeschen(k, (await lesen(req)) || {}, ip);
      return json(res, 200, { ok: true }), true;
    }
    if (r[0] === "ich" && m === "GET") geraetMerken(req, url.searchParams);
    if (r[0] === "ich" && m === "GET") return json(res, 200, { konto: oeffentlich(k), freigabe: true, superAdmin: true, berufe: offeneBerufe(), selbst: { passwort: !!k.hash } }), true;
    if (r[0] === "passwort" && m === "POST") {
      const b = (await lesen(req)) || {};
      // Wer über Zitadel kam und noch kein Passwort hat, setzt eins ohne altes (z. B. für die PC-App)
      if (k.hash && !pruefePasswort(k, b.alt || "")) throw fehler(403, "Altes Passwort stimmt nicht");
      if (!passwortOk(b.neu)) throw fehler(400, "Passwort: mindestens 8 Zeichen");
      k.salt = crypto.randomBytes(16).toString("hex");
      k.hash = hashe(b.neu, k.salt);
      sichereKonten();
      return json(res, 200, { ok: true }), true;
    }
    if (r[0] === "stand" && m === "GET") return json(res, 200, { aufgaben: bank.stand, fortschritt: fortschritt(k.id).rev, inhalte: inhaltStand, moodle: darfMoodle(k), spiele: freunde.offen(k.id), ...(k.rolle === "admin" ? { offen: pool.anzahlOffen() } : {}) }), true;

    if (r[0] === "aufgaben") {
      if (r.length === 1 && m === "GET") return json(res, 200, { stand: bank.stand, aufgaben: aufgabenListe(), korrekturen: bank.korrekturen.slice(-300), meineSterne: meineSterne(k) }), true;
      if (r.length === 3 && r[2] === "bewertung" && m === "POST") return json(res, 200, bewerten(decodeURIComponent(r[1]), ((await lesen(req)) || {}).sterne, k)), true;
      // Ab hier nur Admins. 202: eingereicht, gilt erst nach der Freigabe im Meldungen-Pool.
      admin(k);
      const id = decodeURIComponent(r[1] || "");
      if (r.length === 1 && m === "POST") return json(res, 202, pool.aufgabeNeu((await lesen(req)) || {}, k)), true;
      if (r.length === 2 && id === "import" && m === "POST") return json(res, 202, pool.importieren((await lesen(req)) || {}, k)), true;
      if (r.length === 2 && m === "PUT") return json(res, 202, pool.aufgabeAendern(id, (await lesen(req)) || {}, k)), true;
      if (r.length === 2 && m === "DELETE") return json(res, 202, pool.aufgabeSichtbar(id, false, k, (await lesen(req)) || {})), true;
      if (r.length === 3 && r[2] === "wiederherstellen" && m === "POST") return json(res, 202, pool.aufgabeSichtbar(id, true, k, (await lesen(req)) || {})), true;
    }

    if (r[0] === "mitteilungen" && (await mitteilungen.behandle(req, res, r.slice(1), k, { json, lesen }))) return true;

    if (await freunde.behandle(req, res, url, r.map(decodeURIComponent), k, { json, lesen })) return true;

    if (r[0] === "kalibrierung" && r.length === 1 && m === "POST") return json(res, 200, kalibrieren(((await lesen(req)) || {}).antworten)), true;

    if (r[0] === "fortschritt" && r.length === 1) {
      if (m === "GET") return json(res, 200, fortschritt(k.id)), true;
      if (m === "POST") return json(res, 200, { rev: fortschrittAendern(k.id, (await lesen(req)) || {}) }), true;
    }

    if (r[0] === "meldungen") {
      if (r.length === 1 && m === "POST") return json(res, 201, pool.melden((await lesen(req)) || {}, k)), true;
      if (r.length === 1 && m === "GET") return json(res, 200, pool.sichtbar(k)), true;
      admin(k);
      if (r.length === 2 && m === "GET") return json(res, 200, pool.einzeln(r[1])), true;
      if (r.length === 2 && m === "PUT") return json(res, 200, pool.erledigt(r[1], !!((await lesen(req)) || {}).erledigt, k)), true;
      if (r.length === 3 && r[2] === "freigeben" && m === "POST") return json(res, 200, pool.freigeben(r[1], (await lesen(req)) || {}, k)), true;
      if (r.length === 3 && r[2] === "ablehnen" && m === "POST") return json(res, 200, pool.ablehnen(r[1], (await lesen(req)) || {}, k)), true;
    }

    // Eigenes Moodle-Konto verbinden und Dateien daraus öffnen
    if (r[0] === "moodle") {
      if (!darfMoodle(k)) throw fehler(403, "Moodle ist für dein Konto nicht freigeschaltet");
      if (await moodle.behandle(req, res, r.slice(1), k, { json, lesen })) return true;
    }

    // Verlauf: /verlauf (alles, neueste zuerst), /verlauf/aufgabe/<id>, /verlauf/lexikon/<id>, /verlauf/moodle, /verlauf/moodle-but
    if (r[0] === "verlauf" && m === "GET") {
      admin(k);
      if (r.length === 1) return json(res, 200, pool.verlaufGesamt(+url.searchParams.get("limit") || 200)), true;
      return json(res, 200, pool.verlauf(r.slice(1).map(decodeURIComponent).join(":"))), true;
    }

    if (r[0] === "lexikon" && r.length === 1 && m === "POST") {
      admin(k);
      return json(res, 202, pool.lexikonAendern((await lesen(req)) || {}, k)), true;
    }

    // Alle Nutzer mit Statistik und Geräten; Auswertung der ganzen App ohne Personenbezug (?zeitraum=heute|woche|monat)
    if ((r[0] === "nutzer" || r[0] === "nutzung") && r.length === 1 && m === "GET") {
      superAdmin(k);
      return json(res, 200, r[0] === "nutzer" ? { nutzer: nutzung.nutzer() } : nutzung.auswertung(url.searchParams.get("zeitraum") || "heute")), true;
    }

    // Berufe für alle öffnen oder wieder schließen
    if (r[0] === "berufe" && r.length === 1 && m === "PUT") {
      admin(k);
      return json(res, 200, berufeOeffnen(((await lesen(req)) || {}).offen)), true;
    }

    if (r[0] === "konten") {
      admin(k);
      if (r.length === 1 && m === "GET") return json(res, 200, konten.map(oeffentlich)), true;
      if (r.length === 1 && m === "POST") {
        const b = (await lesen(req)) || {};
        if (b.super) superAdmin(k);
        return json(res, 201, oeffentlich(kontoAnlegen(b))), true;
      }
      const z = konten.find((x) => x.id === r[1]);
      if (!z) throw fehler(404, "Konto nicht gefunden");
      // Sonst käme ein Admin mit einem neuen Passwort an das Konto eines Super-Admins
      if (istSuper(z)) superAdmin(k);
      if (r.length === 2 && m === "PUT") {
        const b = (await lesen(req)) || {};
        if (b.super !== undefined) superAdmin(k);
        const rolleNeu = b.rolle === undefined ? z.rolle : b.rolle;
        const superNeu = rolleNeu === "admin" && (b.super === undefined ? istSuper(z) : b.super === true);
        if (b.super === true && rolleNeu !== "admin") throw fehler(400, "Super-Admin geht nur zusammen mit der Rolle Admin");
        if (b.rolle !== undefined) {
          if (!["admin", "lernen"].includes(b.rolle)) throw fehler(400, "Rolle muss admin oder lernen sein");
          if (z.rolle === "admin" && b.rolle !== "admin" && konten.filter((x) => x.rolle === "admin").length < 2) throw fehler(409, "Der letzte Admin bleibt Admin");
        }
        if (istSuper(z) && !superNeu && konten.filter(istSuper).length < 2) throw fehler(409, "Der letzte Super-Admin bleibt Super-Admin");
        if (b.passwort !== undefined && !passwortOk(b.passwort)) throw fehler(400, "Passwort: mindestens 8 Zeichen");
        z.rolle = rolleNeu;
        if (superNeu) z.super = true; else delete z.super;
        if (b.moodle !== undefined) { if (b.moodle) z.moodle = true; else delete z.moodle; if (!darfMoodle(z)) moodle.trennen(z.id); }
        if (b.passwort !== undefined) {
          z.salt = crypto.randomBytes(16).toString("hex");
          z.hash = hashe(b.passwort, z.salt);
          for (const [h, t] of Object.entries(tokens)) if (t.konto === z.id && z.id !== k.id) delete tokens[h];
          sichereTokens();
          // Neues Passwort vom Admin: die Geräte dieses Kontos bekommen keine Mitteilungen mehr
          if (z.id !== k.id) mitteilungen.kontoEntfernen(z.id);
        }
        sichereKonten();
        return json(res, 200, oeffentlich(z)), true;
      }
      if (r.length === 2 && m === "DELETE") {
        if (z.id === k.id) throw fehler(409, "Das eigene Konto lässt sich nicht löschen");
        kontoLoeschen(z);
        return json(res, 200, { ok: true }), true;
      }
    }

    // Inhalte: Moodle-Links und Nachschlagewerk. Lesen alle Angemeldeten, schreiben nur Admins.
    // Die Links zur Schul-Moodle liegen nur hier auf dem Server, nicht im öffentlichen App-Repo.
    if (r[0] === "inhalte" && r.length === 2) {
      const name = r[1];
      if (!INHALTE.includes(name)) throw fehler(404, "Unbekannter Inhalt");
      if (m === "GET" && istMoodle(name) && !darfMoodle(k)) return json(res, 200, { inhalt: null, geaendert: null }), true;
      if (m === "GET") return json(res, 200, inhaltLesen(name) || { inhalt: null, geaendert: null }), true;
      if (m === "PUT") {
        admin(k);
        const b = (await lesen(req)) || {};
        return json(res, 202, pool.inhaltAendern(name, b.inhalt, k, b)), true;
      }
    }

    // Sicherungen enthalten alle Lernstände und Passwort-Hashes
    if (r[0] === "sicherung" && r.length === 1) {
      superAdmin(k);
      if (m === "GET") return json(res, 200, sicherungErstellen(k)), true;
      if (m === "POST") {
        const b = (await lesen(req, MAX_SICHERUNG)) || {};
        return json(res, 200, zusammenfuehren(b.sicherung, b.zuordnung, { inhalteUebernehmen: !!b.inhalte, schreiben: true, k })), true;
      }
    }
    if (r[0] === "sicherung" && r[1] === "pruefen" && r.length === 2 && m === "POST") {
      superAdmin(k);
      const b = (await lesen(req, MAX_SICHERUNG)) || {};
      return json(res, 200, sicherungPruefen(b.sicherung, b.zuordnung, { inhalteUebernehmen: !!b.inhalte })), true;
    }

    // Eine eigene Fassung der App läuft bei allen, auch bei Super-Admins, und käme so an deren Zugang
    if (r[0] === "app" && r.length === 1 && m === "PUT") {
      superAdmin(k);
      const b = (await lesen(req)) || {};
      if (typeof b.html !== "string" || !/^\s*<!doctype html/i.test(b.html)) throw fehler(400, "html fehlt");
      atomar(datei("app.html"), b.html);
      return json(res, 200, { ok: true, bytes: Buffer.byteLength(b.html) }), true;
    }

    // Installierte und neueste Version (?frisch=1 fragt GitHub gleich noch mal), Update aus dem Release einspielen
    if (r[0] === "app" && r[1] === "update" && r.length === 2) {
      admin(k);
      if (m === "GET") return json(res, 200, await appUpdate.stand(url.searchParams.get("frisch") === "1")), true;
      if (m === "POST") {
        const e = await appUpdate.aktualisieren();
        if (e.geaendert) console.log(`Lernen: Web-App auf ${e.version} aktualisiert durch ${k.name}`);
        return json(res, 200, e), true;
      }
    }

    json(res, 404, { error: "Not found" });
    return true;
  };

  // Für /health: ist die Web-App (app.html) schon hochgeladen?
  const status = () => ({ pfad: "/lernen", app: fs.existsSync(datei("app.html")), mitteilungen: mitteilungen.an });
  const stop = () => { mitteilungen.stop(); freunde.stop(); nutzung.stop(); };

  return { behandle, kontoAnlegen, status, stop, mitteilungen };
};
