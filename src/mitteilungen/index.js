// Mitteilungen im Prüfungsplaner: Geräte je Konto, Schnittstelle, Verteiler, Start und Stopp.
//
// Ablage <DATA_DIR>/lernen/
//   mitteilungen.json     { geraete: { konto: [{ id, kanal, ziel, name, zeitzone, adresse, erstellt, zuletzt }] }, gesendet: [...] }
//   push-schluessel.json  VAPID-Schlüsselpaar, beim ersten Start erzeugt
// Beides gehört nicht in die Sicherung: Geräte melden sich beim nächsten Start der App von selbst wieder an.
//
// Schnittstelle (angemeldet, unter /api/lernen):
//   GET    /mitteilungen                 { an, grund?, schluessel, inhalte, geraete }   Geräte ohne Zieladresse
//   POST   /mitteilungen/geraete         { kanal, ziel, name, zeitzone, adresse } → { id }   gleiche Zieladresse: dasselbe Gerät
//   DELETE /mitteilungen/geraete/:id
//   POST   /mitteilungen/test            { geraet } höchstens 5 in 10 Minuten
//
// Im Server auslösen: mitteilungen.ausloesen("<inhalt>", kontoId, { werte })
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import webpush from "web-push";
import { INHALTE } from "./inhalte.js";
import { pruefeInhalte, mitVorgaben } from "./pruefen.js";
import { zeitzoneOk } from "./fakten.js";
import { faellige, ereignis } from "./zeitplan.js";
import { erstelleWebpush, sauberesZiel } from "./kanaele/webpush.js";

const MAX_GERAETE = 10;
const LOG_TAGE = 40;
const MAX_EREIGNIS = 6; // je Inhalt und Person in 24 Stunden
const NOCHMAL = [1, 5, 15]; // Minuten bis zum nächsten Versuch
const TEST = { anzahl: 5, minuten: 10 };
const MAX_NUTZLAST = 3000;

const fehler = (status, text) => Object.assign(new Error(text), { status });
const atomar = (file, text) => { const tmp = `${file}.${process.pid}.tmp`; fs.writeFileSync(tmp, text); fs.renameSync(tmp, file); };
const lies = (file, leer) => { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return leer; } };

// Absender für die Push-Dienste: öffentliche Adresse (nur https), sonst PUSH_KONTAKT (mailto: oder https:).
export const kontaktAus = ({ oeffentlicheUrl = "", kontakt = "" } = {}) => {
  const ok = (u, arten) => { try { const x = new URL(u); return arten.includes(x.protocol) && !/^(localhost|127\.|\[::1\])/.test(x.hostname) && (x.protocol === "mailto:" ? /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x.pathname) : true); } catch { return false; } };
  if (oeffentlicheUrl && ok(oeffentlicheUrl, ["https:"])) return new URL(oeffentlicheUrl).origin;
  if (kontakt && ok(kontakt, ["mailto:", "https:"])) return kontakt;
  return "";
};
const adresseOk = (a) => { try { const u = new URL(a); return ["https:", "http:"].includes(u.protocol) && !u.username && !u.password ? u.origin : ""; } catch { return ""; } };

// kanaele: zum Testen eigene Kanäle statt Web Push. uhr: () => Date. takt: false schaltet den Minutentakt ab.
// zusatz(konto, datum) → weitere Werte für Bedingungen und Platzhalter (Freunde, Spiele)
// lernstand(konto) → { settings, lists }, aufgaben() → Aufgaben der Bank, konto(id) → Konto oder null
export const erstelleMitteilungen = ({ dir, lernstand, aufgaben = () => ({}), konto, zusatz = () => ({}), push = {}, kanaele, uhr = () => new Date(), takt = true }) => {
  const fehlerInhalte = pruefeInhalte(push.inhalte || INHALTE);
  if (fehlerInhalte.length) throw new Error(`Mitteilungen: Inhalte ungültig\n${fehlerInhalte.join("\n")}`);
  const inhalte = (push.inhalte || INHALTE).map(mitVorgaben);
  const datei = (n) => path.join(dir, n);

  // Ohne Absender bleibt die Funktion aus, der Server läuft trotzdem.
  const kontakt = kontaktAus(push);
  let grund = "";
  let schluessel = null;
  if (!kanaele) {
    if (!kontakt) grund = "Auf dem Server fehlt OEFFENTLICHE_URL (https) oder PUSH_KONTAKT. Ein Admin muss das einstellen.";
    else {
      schluessel = lies(datei("push-schluessel.json"), null);
      if (!schluessel || !schluessel.publicKey || !schluessel.privateKey) {
        schluessel = webpush.generateVAPIDKeys();
        atomar(datei("push-schluessel.json"), JSON.stringify(schluessel));
        fs.chmodSync(datei("push-schluessel.json"), 0o600);
        console.log("Mitteilungen: neues Schlüsselpaar für Web Push angelegt");
      }
      kanaele = { webpush: erstelleWebpush({ schluessel, kontakt, ...(push.senden ? { senden: push.senden } : {}) }) };
    }
  }
  kanaele = kanaele || {};
  const an = !grund && Object.keys(kanaele).length > 0;
  const oeffentlicherSchluessel = schluessel ? schluessel.publicKey : push.schluessel || "";

  const stand = lies(datei("mitteilungen.json"), {});
  const geraete = stand.geraete && typeof stand.geraete === "object" ? stand.geraete : {};
  let gesendet = Array.isArray(stand.gesendet) ? stand.gesendet : [];
  const sichere = () => atomar(datei("mitteilungen.json"), JSON.stringify({ geraete, gesendet }));
  const tests = new Map();
  let nachholen = [];

  const zielSchluessel = (ziel) => crypto.createHash("sha256").update(JSON.stringify(ziel.endpoint || ziel)).digest("hex");
  const ohneZiel = (g) => ({ id: g.id, kanal: g.kanal, name: g.name, zeitzone: g.zeitzone, erstellt: g.erstellt, zuletzt: g.zuletzt });

  const geraetAnmelden = (kontoId, b = {}) => {
    if (!an) throw fehler(503, grund || "Mitteilungen sind auf dem Server aus");
    const kanal = kanaele[b.kanal];
    if (!kanal) throw fehler(400, "Unbekannter Kanal");
    if (!kanal.pruefeZiel(b.ziel)) throw fehler(400, "Dieses Ziel nimmt der Server nicht an");
    if (!zeitzoneOk(b.zeitzone)) throw fehler(400, "Zeitzone fehlt");
    const adresse = adresseOk(b.adresse);
    if (!adresse) throw fehler(400, "Adresse der App fehlt");
    const ziel = b.kanal === "webpush" ? sauberesZiel(b.ziel) : b.ziel;
    const sch = zielSchluessel(ziel);
    const jetzt = uhr().toISOString();
    // Dieselbe Zieladresse gehört nur zu einem Konto: zuletzt angemeldet gewinnt
    for (const [k, liste] of Object.entries(geraete)) {
      if (k === kontoId) continue;
      geraete[k] = liste.filter((g) => g.schluessel !== sch);
      if (!geraete[k].length) delete geraete[k];
    }
    const meine = (geraete[kontoId] = geraete[kontoId] || []);
    let g = meine.find((x) => x.schluessel === sch);
    const name = String(b.name || "Gerät").replace(/[\u0000-\u001f]/g, "").slice(0, 40) || "Gerät";
    if (g) Object.assign(g, { kanal: b.kanal, ziel, name, zeitzone: b.zeitzone, adresse, zuletzt: jetzt });
    else {
      g = { id: "g" + crypto.randomBytes(6).toString("hex"), kanal: b.kanal, ziel, schluessel: sch, name, zeitzone: b.zeitzone, adresse, erstellt: jetzt, zuletzt: jetzt };
      meine.push(g);
      // Höchstens 10 Geräte: das am längsten nicht gesehene fällt raus
      while (meine.length > MAX_GERAETE) meine.splice(meine.indexOf(meine.reduce((a, x) => (x.zuletzt < a.zuletzt ? x : a))), 1);
    }
    sichere();
    return { id: g.id, ...ohneZiel(g) };
  };

  const geraetEntfernen = (kontoId, id) => {
    const meine = geraete[kontoId] || [];
    if (!meine.some((g) => g.id === id)) throw fehler(404, "Gerät nicht gefunden");
    geraete[kontoId] = meine.filter((g) => g.id !== id);
    if (!geraete[kontoId].length) delete geraete[kontoId];
    nachholen = nachholen.filter((n) => n.geraet !== id);
    sichere();
    return { ok: true };
  };
  const kontoEntfernen = (kontoId) => {
    if (!geraete[kontoId]) return;
    delete geraete[kontoId];
    nachholen = nachholen.filter((n) => n.konto !== kontoId);
    sichere();
  };

  // Zeitzone der Person: die des zuletzt gemeldeten Geräts
  const zeitzoneVon = (kontoId) => {
    const l = geraete[kontoId] || [];
    if (!l.length) return null;
    return l.reduce((a, g) => (g.zuletzt > a.zuletzt ? g : a)).zeitzone;
  };

  const nachrichtFuer = (g, n) => {
    const nachricht = { id: crypto.randomBytes(6).toString("hex"), inhalt: n.inhalt, titel: n.titel, text: n.text, ziel: n.ziel, ablauf: n.ablauf, adresse: `${g.adresse}/lernen#${n.ziel}` };
    if (Buffer.byteLength(JSON.stringify(nachricht)) > MAX_NUTZLAST) return null;
    return nachricht;
  };

  // Ein Gerät, ein Versuch. Ergebnis: ok | weg | spaeter | fehler
  const zustellen = async (kontoId, g, nachricht, versuch = 0) => {
    const kanal = kanaele[g.kanal];
    if (!kanal) return "fehler";
    let r;
    try { r = await kanal.senden(g.ziel, nachricht); } catch { r = "spaeter"; }
    if (r === "weg") {
      if (geraete[kontoId]) { geraete[kontoId] = geraete[kontoId].filter((x) => x.id !== g.id); if (!geraete[kontoId].length) delete geraete[kontoId]; sichere(); }
    } else if (r === "spaeter" && versuch < NOCHMAL.length) {
      const wann = uhr().getTime() + NOCHMAL[versuch] * 60_000;
      if (wann < nachricht.ablauf) nachholen.push({ konto: kontoId, geraet: g.id, nachricht, versuch: versuch + 1, wann });
    } else if (r !== "ok" && r !== "spaeter") console.warn(`Mitteilungen: ${nachricht.inhalt} an Gerät ${g.id} nicht zugestellt (${r})`);
    return r;
  };

  const anAlle = async (kontoId, n, nurGeraet) => {
    const liste = (geraete[kontoId] || []).filter((g) => !nurGeraet || g.id === nurGeraet);
    const ergebnisse = [];
    for (const g of liste) {
      const nachricht = nachrichtFuer(g, n);
      ergebnisse.push(nachricht ? await zustellen(kontoId, g, nachricht) : "fehler");
    }
    return ergebnisse;
  };

  const kuerzen = (jetzt) => {
    const grenze = new Date(jetzt.getTime() - LOG_TAGE * 86400_000).toISOString();
    gesendet = gesendet.filter((x) => x.zeit >= grenze);
  };

  let laeuft = false;
  // Ein Durchlauf: alle Konten mit Geräten, dann fällige Wiederholungen
  const tick = async (jetzt = uhr()) => {
    if (!an || laeuft) return;
    laeuft = true;
    try {
      kuerzen(jetzt);
      for (const kontoId of Object.keys(geraete)) {
        const k = konto(kontoId);
        if (!k) { kontoEntfernen(kontoId); continue; }
        const zeitzone = zeitzoneVon(kontoId);
        if (!zeitzone) continue;
        let liste;
        try {
          liste = faellige({ jetzt, zeitzone, inhalte, lernstand: lernstand(kontoId), aufgaben: aufgaben(), name: k.name, zusatz: (datum) => zusatz(kontoId, datum), gesendet: gesendet.filter((x) => x.konto === kontoId) });
        } catch (e) { console.warn(`Mitteilungen: Fehler beim Planen (${e.message})`); continue; }
        if (!liste.length) continue;
        // Erst merken, dann senden: nach einem Neustart mitten im Senden kommt nichts doppelt
        for (const n of liste) gesendet.push({ konto: kontoId, inhalt: n.inhalt, datum: n.datum, zeit: jetzt.toISOString(), auto: true, wichtig: n.wichtig });
        sichere();
        for (const n of liste) await anAlle(kontoId, n);
      }
      const jetztMs = jetzt.getTime();
      const dran = nachholen.filter((n) => n.wann <= jetztMs);
      nachholen = nachholen.filter((n) => n.wann > jetztMs);
      for (const n of dran) {
        if (n.nachricht.ablauf <= jetztMs) continue;
        const g = (geraete[n.konto] || []).find((x) => x.id === n.geraet);
        if (g) await zustellen(n.konto, g, n.nachricht, n.versuch);
      }
    } finally { laeuft = false; }
  };

  // Ereignis auslösen, z. B. ausloesen("neue-meldung", kontoId, { werte: { titel } })
  const ausloesen = async (inhaltId, kontoId, { werte, geraet, immer = false } = {}) => {
    if (!an) return [];
    const e = inhalte.find((x) => x.id === inhaltId && x.ereignis);
    const k = konto(kontoId);
    const zeitzone = zeitzoneVon(kontoId);
    if (!e || !k || !zeitzone) return [];
    const jetzt = uhr();
    // Höchstens ein paar Mal am Tag dieselbe Art, sonst nerven viele Spiele auf einmal
    if (!immer && gesendet.filter((x) => x.konto === kontoId && x.inhalt === inhaltId && jetzt.getTime() - new Date(x.zeit).getTime() < 86400_000).length >= MAX_EREIGNIS) return [];
    const n = ereignis({ jetzt, zeitzone, inhalt: e, lernstand: lernstand(kontoId), aufgaben: aufgaben(), name: k.name, werte, immer });
    if (!n) return [];
    gesendet.push({ konto: kontoId, inhalt: n.inhalt, datum: n.datum, zeit: jetzt.toISOString(), auto: false });
    sichere();
    return anAlle(kontoId, n, geraet);
  };

  const test = async (kontoId, geraet) => {
    const jetzt = uhr().getTime();
    const t = (tests.get(kontoId) || []).filter((x) => jetzt - x < TEST.minuten * 60_000);
    if (t.length >= TEST.anzahl) throw fehler(429, "Zu viele Tests. Warte ein paar Minuten.");
    if (!(geraete[kontoId] || []).some((g) => g.id === geraet)) throw fehler(404, "Gerät nicht gefunden");
    tests.set(kontoId, [...t, jetzt]);
    const [r] = await ausloesen("test", kontoId, { geraet, immer: true });
    return { ok: r === "ok", ergebnis: r || "fehler" };
  };

  const geraeteVon = (kontoId) => (geraete[kontoId] || []).map(ohneZiel);
  const ansicht = (kontoId) => ({
    an,
    ...(grund ? { grund } : {}),
    schluessel: oeffentlicherSchluessel,
    inhalte: inhalte.filter((e) => e.schalter).map((e) => ({ id: e.id, titel: e.titel, info: e.info, ...(e.ereignis ? { ereignis: true } : { zeit: e.zeit }), ...(e.vorgabeAus ? { vorgabeAus: true } : {}), zeitWaehlbar: e.zeitWaehlbar, wichtig: e.wichtig })),
    geraete: geraeteVon(kontoId),
  });

  // r: Pfad hinter /api/lernen/mitteilungen
  const behandle = async (req, res, r, k, { json, lesen }) => {
    const m = req.method;
    if (r.length === 0 && m === "GET") return json(res, 200, ansicht(k.id)), true;
    if (r[0] === "geraete" && r.length === 1 && m === "POST") return json(res, 200, geraetAnmelden(k.id, (await lesen(req)) || {})), true;
    if (r[0] === "geraete" && r.length === 2 && m === "DELETE") return json(res, 200, geraetEntfernen(k.id, r[1])), true;
    if (r[0] === "test" && r.length === 1 && m === "POST") return json(res, 200, await test(k.id, ((await lesen(req)) || {}).geraet)), true;
    return false;
  };

  let timer = null;
  const start = () => {
    if (!takt || !an || timer) return;
    timer = setInterval(() => { tick().catch((e) => console.warn(`Mitteilungen: ${e.message}`)); }, 60_000);
    timer.unref?.();
  };
  const stop = () => { if (timer) clearInterval(timer); timer = null; };

  return { an, grund, behandle, tick, ausloesen, kontoEntfernen, geraetEntfernen, geraeteVon, start, stop, inhalte };
};
