// Freunde, Scoreboard, Tages-Challenge, Spiele, K.-o.-Turniere und Live-Quiz für den Prüfungsplaner.
//
// Ablage in <DATA_DIR>/lernen/
//   freunde.json  { paare: [{ a, b, am }], anfragen: [{ von, an, am }], einstellungen: { konto: { global, suchbar, zeigen } }, bilanz: { konto: { spiele, siege, turniere } } }
//   spiele.json   { spiele: { id: … }, turniere: { id: … }, tage: { "JJJJ-MM-TT": { fragen, ergebnisse, wort, berufe?: { but: { fragen, ergebnisse, wort } } } } }
//   gespielt.json { konto: { Frage: Sekunde } }  wann eine Person welche Frage zuletzt im Spiel hatte. Steuert nur die Auswahl, geht an niemanden.
//
// Freundschaften und Spiele gehen über Berufe hinweg, nur die Tages-Challenge hat jeder Beruf für sich.
// Im selben Beruf kommen alle Fragen aus diesem Beruf. Spielen verschiedene Berufe zusammen („gemischt“), hängt es vom Spiel ab:
//   Blitzduell, K.-o.-Duell, Live-Quiz   alle bekommen dieselben Fragen, nur aus Technik, die alle lernen (GEMEINSAM in aufgaben.js)
//   Rennen, Stimmt das?, Karriereleiter  jede Person bekommt Fragen aus dem eigenen Beruf, an jeder Stelle gleich schwer
//   Der Weg zur Show (Brettspiel)        jede Person bekommt Fragen aus dem eigenen Beruf
//   Fachwort                             dasselbe Wort für alle, die App nimmt eins aus den gemeinsamen Fächern
// Spiele merken sich beim Anlegen, wer für welchen Beruf spielt: beruf (alle im selben, fehlt vor 0.18.0: „vt“)
// oder gemischt mit berufe { konto: beruf } und, bei eigenen Fragen, fragenJe { beruf: [...] } statt fragen.
//
// Sichtbar für andere: Name, Profilbild, Outfit, XP, Lerntage (Tag und Anzahl), Serie, Wochenpunkte, Tagesziel und Spielergebnisse, und das nur für Freunde.
// Im globalen Scoreboard steht nur, wer zugestimmt hat. Prüfungsreife, Fehler und Antworten gehen an niemanden.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { ortszeit, plusTage, tageZwischen, spielstand, serie, zielGeschafft } from "../mitteilungen/fakten.js";
import { duellThemen, duellFragen, vieleFragen, aussagen, leiterFragen, tagesFragen, mische, gemeinsameFragen, gemeinsameThemen, vieleJeBeruf, aussagenJeBeruf, fragenZahl, schluessel, GEMEINSAM } from "./aufgaben.js";
import { ARTEN, RUNDEN, FRAGEN, SEK, VERSUCHE, werten, rangliste, siegerVon, dran, waehlt, rundeWerten, duellStand, duellSieger, ersteRunde, naechsteRunde } from "./regeln.js";
import { FIGUREN, neuesBrett, brettFragen, frageOffen, wuerfeln, beantworten as brettAntwort, verpassen, weitergeben, gewonnen, brettAnsicht } from "./brett.js";
import { erstelleLive, LIVE } from "./live.js";
import { BERUFE, bankFuer, berufVonLf } from "../berufe.js";
import { avatarVon, lerntage } from "../profil.js";

const TZ = "Europe/Berlin"; // Tag und Woche gelten für alle gleich
const STUNDE = 3600_000;
export const FRIST = { spiel: 72 * STUNDE, brett: 48 * STUNDE, ko: 24 * STUNDE, anmeldung: 24 * STUNDE };
const BRETT_VERPASST = 2; // so oft hintereinander nicht gewürfelt: raus
const BRETT_DABEI = 30_000; // wer das Spiel gerade offen hat, sieht es selbst und bekommt keine Mitteilung
const BEHALTEN = 14 * 24 * STUNDE; // beendete Spiele
const TAGE_BEHALTEN = 60;
const MAX = { freunde: 200, anfragen: 50, offen: 30, treffer: 10, turnier: 8, gespielt: 1500 };
const VORGABE = { global: false, suchbar: true, zeigen: false };

const obj = (x) => (x && typeof x === "object" && !Array.isArray(x) ? x : {});
const fehler = (status, text) => Object.assign(new Error(text), { status });
const atomar = (file, t) => { const tmp = `${file}.${process.pid}.tmp`; fs.writeFileSync(tmp, t); fs.renameSync(tmp, file); };
const lies = (file, leer) => { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return leer; } };
const neueId = (p) => p + crypto.randomBytes(6).toString("hex");

// beruf(id) → Beruf der Person, konten() → alle Konten, lernstand(id) → { settings, lists }, aufgaben() → Bank, schwierigkeit(id) → Elo oder undefined
// darfBeruf(id, beruf) → sieht die Person diesen Beruf schon? (offen für alle oder Vorschau für Admins)
// melde(inhalt, konto, werte) löst eine Mitteilung aus
export const erstelleFreunde = ({ dir, konten, lernstand, aufgaben, beruf = () => "vt", darfBeruf = () => true, schwierigkeit = () => undefined, melde = () => {}, uhr = () => new Date(), zufall = Math.random, takt = true }) => {
  const datei = (n) => path.join(dir, n);
  const f0 = obj(lies(datei("freunde.json"), {}));
  const netz = { paare: Array.isArray(f0.paare) ? f0.paare : [], anfragen: Array.isArray(f0.anfragen) ? f0.anfragen : [], einstellungen: obj(f0.einstellungen), bilanz: obj(f0.bilanz) };
  const s0 = obj(lies(datei("spiele.json"), {}));
  const spiele = obj(s0.spiele), turniere = obj(s0.turniere), tage = obj(s0.tage), gelerntAm = obj(s0.gelerntAm); // gelerntAm: { konto: Tag, an dem das Ziel zuletzt geschafft war }
  const sichereNetz = () => atomar(datei("freunde.json"), JSON.stringify(netz));
  const sichereSpiele = () => atomar(datei("spiele.json"), JSON.stringify({ spiele, turniere, tage, gelerntAm }));

  // ---- Abwechslung: gespielte Fragen je Person ----
  const sek = (d) => Math.floor(new Date(d).getTime() / 1000);
  // Nur was wirklich zu sehen war: Im Rennen und bei „Stimmt das?“ liegen mehr Fragen bereit, als jemand schafft
  const gesehenIn = (s, k) => {
    if (s.art === "blitzduell") return (s.runden || []).filter((r) => r.antworten[k]).flatMap((r) => r.fragen);
    const e = obj(s.ergebnisse)[k];
    const l = s.fragenJe ? s.fragenJe[s.berufe[k]] : s.fragen;
    // Spiele von vor dieser Version haben kein „beantwortet“: schätzen
    return e && l ? l.slice(0, e.beantwortet ?? { rennen: e.richtig + 1, stimmt: 15 }[s.art] ?? l.length) : [];
  };
  const gespielt = (() => {
    const da = lies(datei("gespielt.json"), null);
    if (da) return obj(da);
    // Erster Start mit dieser Version: aus den Spielen der letzten zwei Wochen
    const neu = {};
    for (const s of Object.values(spiele)) for (const k of s.spieler || []) for (const f of gesehenIn(s, k)) (neu[k] = neu[k] || {})[schluessel(f)] = sek(s.ende || s.erstellt);
    return neu;
  })();
  const merken = () => atomar(datei("gespielt.json"), JSON.stringify(gespielt));
  const merke = (ids, fragen) => {
    if (!fragen.length) return;
    const t = sek(uhr());
    for (const k of ids) {
      const m = { ...obj(gespielt[k]), ...Object.fromEntries(fragen.map((f) => [schluessel(f), t])) };
      const l = Object.entries(m);
      gespielt[k] = l.length > MAX.gespielt ? Object.fromEntries(l.sort((x, y) => y[1] - x[1]).slice(0, MAX.gespielt)) : m;
    }
    merken();
  };
  // Für neue Fragen: was irgendwer aus der Gruppe schon hatte, dazu alles aus Spielen, die noch offen sind
  const bekannt = (ids, dran = new Set()) => {
    const m = new Map();
    const plus = (x, t) => { if (!(m.get(x) >= t)) m.set(x, t); };
    for (const k of ids) for (const [x, t] of Object.entries(obj(gespielt[k]))) plus(x, t);
    for (const s of Object.values(spiele)) {
      if (s.stand !== "laeuft" || !s.spieler.some((k) => ids.includes(k))) continue;
      const vorn = (l) => (["rennen", "stimmt"].includes(s.art) ? l.slice(0, 15) : l); // weiter kommt dort kaum jemand
      for (const l of [s.fragen || [], ...Object.values(s.fragenJe || {}), ...(s.runden || []).map((r) => r.fragen)]) for (const f of vorn(l)) plus(schluessel(f), sek(uhr()));
    }
    for (const x of dran) m.set(x, Infinity);
    return m;
  };

  const konto = (id) => konten().find((k) => k.id === id) || null;
  const name = (id) => (konto(id) || {}).name || "Gelöschtes Konto";
  const ms = () => uhr().getTime();
  const inMs = (n) => new Date(ms() + n).toISOString();
  const heute = () => ortszeit(uhr(), TZ);

  // ---- Freunde ----
  const einstellungen = (k) => ({ ...VORGABE, ...obj(netz.einstellungen[k]) });
  const freundeVon = (k) => netz.paare.filter((p) => p.a === k || p.b === k).map((p) => (p.a === k ? p.b : p.a)).filter(konto);
  const sindFreunde = (a, b) => netz.paare.some((p) => (p.a === a && p.b === b) || (p.a === b && p.b === a));
  const anfrage = (von, an) => netz.anfragen.find((x) => x.von === von && x.an === an);
  const ohneAnfragen = (a, b) => { netz.anfragen = netz.anfragen.filter((x) => !((x.von === a && x.an === b) || (x.von === b && x.an === a))); };

  const profil = (id) => {
    const l = obj(lernstand(id));
    const settings = obj(l.settings);
    const { datum, wochentag } = heute();
    const g = spielstand(settings, obj(obj(l.lists).days), datum);
    let woche = 0;
    for (let i = 0; i < wochentag; i++) { const x = Number(g.xpTage[plusTage(datum, -i)]); if (x > 0 && isFinite(x)) woche += Math.round(x); }
    const b = obj(netz.bilanz[id]);
    const outfit = settings.antje && typeof settings.outfit === "string" && /^[a-z0-9-]{1,40}$/.test(settings.outfit) && obj(settings.sammlung)[`outfit:${settings.outfit}`] ? settings.outfit : null;
    const avatar = avatarVon(settings);
    return { id, name: name(id), beruf: beruf(id), woche, serie: serie(g, datum), ziel: zielGeschafft(g, datum), siege: b.siege || 0, turniere: b.turniere || 0, ...(outfit ? { outfit } : {}), ...(avatar ? { avatar } : {}) };
  };
  // Nur das Aussehen, für Spiele. Sehen nur Freunde, alle anderen bekommen in der App die Standard-Antje.
  const bild = (k, id) => {
    if (id !== k && !sindFreunde(k, id)) return {};
    const { avatar, outfit } = profil(id);
    return { ...(avatar ? { avatar } : {}), ...(outfit ? { outfit } : {}) };
  };
  // Ganze Profilseite, nur für Freunde und einen selbst
  const profilSeite = (k, id) => {
    if (!konto(id) || (id !== k && !sindFreunde(k, id))) throw fehler(404, "Person nicht gefunden");
    const l = obj(lernstand(id));
    const { datum } = heute();
    const days = obj(obj(l.lists).days);
    const xp = Number(obj(obj(l.settings).gamification).xp);
    return { ...profil(id), xp: xp > 0 && isFinite(xp) ? Math.round(xp) : 0, tage: lerntage(days, datum) };
  };

  const suche = (k, q) => {
    const t = String(q || "").trim().toLowerCase();
    if (t.length < 3) throw fehler(400, "Mindestens drei Buchstaben");
    return konten()
      .filter((x) => x.id !== k && x.name.toLowerCase().includes(t) && (einstellungen(x.id).suchbar || sindFreunde(k, x.id)))
      .sort((x, y) => y.name.toLowerCase().startsWith(t) - x.name.toLowerCase().startsWith(t) || x.name.localeCompare(y.name, "de"))
      .slice(0, MAX.treffer)
      .map((x) => ({ id: x.id, name: x.name, status: sindFreunde(k, x.id) ? "freund" : anfrage(k, x.id) ? "angefragt" : anfrage(x.id, k) ? "anfrage" : "frei" }));
  };

  const befreunden = (a, b) => {
    ohneAnfragen(a, b);
    if (!sindFreunde(a, b)) netz.paare.push({ a, b, am: uhr().toISOString() });
    sichereNetz();
  };
  const anfragen = (k, an) => {
    const z = typeof an === "string" ? konto(an) : null;
    // Wer nicht gefunden werden will, sieht von außen aus wie nicht vorhanden. Eigene Anfragen darf man trotzdem beantworten.
    if (!z || z.id === k || (!einstellungen(z.id).suchbar && !anfrage(z.id, k) && !sindFreunde(k, z.id))) throw fehler(404, "Person nicht gefunden");
    if (sindFreunde(k, z.id)) return { ok: true, status: "freund" };
    if (freundeVon(k).length >= MAX.freunde) throw fehler(409, `Höchstens ${MAX.freunde} Freunde`);
    if (anfrage(z.id, k)) { befreunden(k, z.id); return { ok: true, status: "freund" }; }
    if (!anfrage(k, z.id)) {
      if (netz.anfragen.filter((x) => x.von === k).length >= MAX.anfragen) throw fehler(429, "Zu viele offene Anfragen");
      netz.anfragen.push({ von: k, an: z.id, am: uhr().toISOString() });
      sichereNetz();
      melde("freund-anfrage", z.id, { gegner: name(k) });
    }
    return { ok: true, status: "angefragt" };
  };
  const beantworten = (k, von, ja) => {
    if (!anfrage(von, k)) throw fehler(404, "Anfrage nicht gefunden");
    if (ja) befreunden(k, von);
    else { ohneAnfragen(k, von); sichereNetz(); }
    return uebersicht(k);
  };
  const entfernen = (k, id) => {
    netz.paare = netz.paare.filter((p) => !((p.a === k && p.b === id) || (p.a === id && p.b === k)));
    ohneAnfragen(k, id);
    sichereNetz();
    return uebersicht(k);
  };
  const einstellen = (k, b) => {
    const e = einstellungen(k);
    for (const x of Object.keys(VORGABE)) if (typeof b[x] === "boolean") e[x] = b[x];
    netz.einstellungen[k] = e;
    sichereNetz();
    return e;
  };
  const uebersicht = (k) => ({
    ich: profil(k),
    freunde: freundeVon(k).map(profil).sort((x, y) => x.name.localeCompare(y.name, "de")),
    anfragen: {
      rein: netz.anfragen.filter((x) => x.an === k && konto(x.von)).map((x) => ({ id: x.von, name: name(x.von) })),
      raus: netz.anfragen.filter((x) => x.von === k && konto(x.an)).map((x) => ({ id: x.an, name: name(x.an) })),
    },
    einstellungen: einstellungen(k),
    brett: true, // Brettspiel gegen Freunde
    waben: true, // Wortwabe gegen Freunde
    gemischt: true, // Spiele zwischen Berufen: Die App bietet sie nur an, wenn der Server sie kennt
  });
  // Punkte der laufenden Woche. Freunde stehen immer zusammen, global nur mit Zustimmung.
  const scoreboard = (k, art) => {
    const global = art === "global";
    const ids = global ? konten().map((x) => x.id).filter((id) => einstellungen(id).global) : [k, ...freundeVon(k)];
    const { datum, wochentag } = heute();
    const liste = ids.map(profil).sort((x, y) => y.woche - x.woche || y.serie - x.serie || x.name.localeCompare(y.name, "de"))
      .map((p) => ({ name: p.name, woche: p.woche, serie: p.serie, siege: p.siege, turniere: p.turniere, ich: p.id === k, ...(global ? {} : { id: p.id }), ...(p.outfit ? { outfit: p.outfit } : {}), ...(p.avatar ? { avatar: p.avatar } : {}) }));
    return { ab: plusTage(datum, 1 - wochentag), dabei: !global || einstellungen(k).global, liste };
  };

  // ---- Spiele ----
  const zaehle = (ids, sieger, feld = "siege") => {
    for (const id of ids) {
      if (!konto(id)) continue;
      const b = (netz.bilanz[id] = { spiele: 0, siege: 0, turniere: 0, ...obj(netz.bilanz[id]) });
      if (feld === "siege") b.spiele++;
      if (sieger.includes(id)) b[feld]++;
    }
    sichereNetz();
  };
  const beenden = (s, sieger, ids) => {
    s.stand = "fertig"; s.sieger = sieger; s.ende = uhr().toISOString();
    zaehle(ids, sieger);
    if (s.turnier && turniere[s.turnier]) turnierWeiter(turniere[s.turnier]);
  };
  const verfallen = (s) => {
    s.stand = "abgelaufen"; s.sieger = []; s.ende = uhr().toISOString();
    if (s.turnier && turniere[s.turnier]) turnierWeiter(turniere[s.turnier]);
  };
  const abgelehnt = (s, id) => (s.abgelehnt || []).includes(id);

  // ---- Brettspiel ----
  const berufIn = (s, k) => (s.gemischt ? s.berufe[k] : s.beruf || "vt");
  const brettAktiv = (s) => s.spieler.filter((k) => !abgelehnt(s, k));
  const brettOffen = new Map(); // `Spiel:Konto` → zuletzt geöffnet, nur im Speicher
  const brettWartet = new Map(); // Spiel → { konto, seit }: Mitteilung, falls die Person es doch nicht mehr sieht
  const dranMelden = (s, von) => melde("spiel-dran", s.brett.dran, { gegner: name(von || s.spieler.find((k) => k !== s.brett.dran && !abgelehnt(s, k))), spielname: ARTEN.brett.name });
  const brettWeiter = (s) => {
    const k = s.brett.dran;
    weitergeben(s.brett, s.spieler, brettAktiv(s));
    s.bis = inMs(FRIST.brett);
    brettWartet.delete(s.id);
    if (s.brett.dran === k) return;
    if (ms() - (brettOffen.get(`${s.id}:${s.brett.dran}`) ?? -Infinity) <= BRETT_DABEI) brettWartet.set(s.id, { konto: s.brett.dran, seit: ms() });
    else dranMelden(s, abgelehnt(s, k) ? null : k);
  };
  const brettGesehen = (s, k) => {
    if (s.art !== "brett" || s.stand !== "laeuft") return;
    brettOffen.set(`${s.id}:${k}`, ms());
    if ((brettWartet.get(s.id) || {}).konto === k) brettWartet.delete(s.id);
  };
  const brettNachholen = () => {
    for (const [id, w] of brettWartet) {
      if (ms() - w.seit <= BRETT_DABEI) continue;
      brettWartet.delete(id);
      const s = spiele[id];
      if (s && s.stand === "laeuft" && s.brett.dran === w.konto) dranMelden(s);
    }
    for (const [x, t] of brettOffen) if (ms() - t > BRETT_DABEI) brettOffen.delete(x);
  };
  // Nach jedem Zug, beim Aussteigen und wenn die Frist vorbei ist
  const brettPruefen = (s, vorbei) => {
    const b = s.brett;
    const mitgespielt = () => s.spieler.filter((k) => b.spieler[k].wuerfe);
    const sieger = gewonnen(b);
    if (sieger) return beenden(s, [sieger], mitgespielt());
    if (vorbei) {
      verpassen(b, "verpasst");
      if (b.spieler[b.dran].verpasst >= BRETT_VERPASST) s.abgelehnt = [...(s.abgelehnt || []), b.dran];
    }
    const aktiv = brettAktiv(s);
    if (aktiv.length < 2) {
      // Wer übrig bleibt, gewinnt, aber nur, wenn die Person wirklich noch spielt
      const p = aktiv[0] && b.spieler[aktiv[0]];
      return p && p.wuerfe && !p.verpasst && mitgespielt().length > 1 ? beenden(s, aktiv, mitgespielt()) : verfallen(s);
    }
    if (vorbei) return brettWeiter(s);
    if (abgelehnt(s, b.dran)) { verpassen(b, "raus"); brettWeiter(s); }
  };
  // nr: der Zug, den die App meint. Kam die Antwort beim letzten Mal nicht an, schickt sie ihn noch mal, und er zählt trotzdem nur einmal.
  const brettZug = (s, k, tun, b) => {
    if (s.art !== "brett") throw fehler(404, "Spiel nicht gefunden");
    const g = s.brett;
    const letzter = g.zuege[g.zuege.length - 1];
    const meiner = letzter && letzter.wer === k && letzter.nr === b.nr;
    if (meiner && (tun === "wuerfeln" || (g.frage && g.frage.wahl !== undefined))) return zeige(s, k);
    laeuft(s);
    if (tun === "figur") {
      if (g.spieler[k].wuerfe) throw fehler(409, "Die Figur steht schon auf dem Brett");
      if (!FIGUREN.includes(b.figur)) throw fehler(400, "Diese Figur gibt es nicht");
      if (s.spieler.some((x) => x !== k && g.spieler[x].figur === b.figur)) throw fehler(409, "Diese Figur ist schon vergeben");
      g.spieler[k].figur = b.figur;
      sichereSpiele();
      return zeige(s, k);
    }
    if (!binDran(s, k)) throw fehler(409, "Du bist gerade nicht dran");
    if (tun === "wuerfeln") {
      if (frageOffen(g)) throw fehler(409, "Beantworte zuerst die Frage");
      if (b.nr !== undefined && b.nr !== g.nr + 1) throw fehler(409, "Das Spiel ist schon weiter");
      wuerfeln(g, bank(berufIn(s, k)), zufall, bekannt([k]));
      if (frageOffen(g)) merke([k], [g.frage]);
    } else {
      if (!frageOffen(g) || !meiner) throw fehler(409, "Gerade ist keine Frage offen");
      if (!g.frage.optionen.includes(b.antwort)) throw fehler(400, "Antwort fehlt");
      brettAntwort(g, b.antwort);
    }
    pruefen(s);
    if (s.stand === "laeuft") { if (frageOffen(g)) s.bis = inMs(FRIST.brett); else brettWeiter(s); }
    sichereSpiele();
    return zeige(s, k);
  };

  // Alle gespielt oder Frist vorbei? vorbei: nicht mehr warten
  const pruefen = (s, vorbei = false) => {
    if (s.stand !== "laeuft") return;
    if (s.art === "brett") return brettPruefen(s, vorbei);
    if (s.art === "blitzduell") {
      const d = dran(s);
      const weg = s.spieler.find((k) => abgelehnt(s, k));
      if (!d) return beenden(s, duellSieger(s), s.spieler);
      if (!vorbei && !weg) return;
      // Wer nicht weiterspielt, verliert, wenn die andere Person schon gespielt hat
      const verlierer = weg || d.konto;
      const gegner = s.spieler.find((k) => k !== verlierer);
      if (s.runden.some((r) => r.antworten[gegner])) return beenden(s, [gegner], s.spieler);
      return verfallen(s);
    }
    const da = Object.keys(s.ergebnisse);
    if (!vorbei && s.spieler.some((k) => !s.ergebnisse[k] && !abgelehnt(s, k))) return;
    if (s.art === "ko") {
      if (!da.length) return verfallen(s);
      return beenden(s, [rangliste(s.ergebnisse)[0].konto], s.spieler);
    }
    if (da.length < 2) return verfallen(s);
    beenden(s, siegerVon(s.ergebnisse), da);
  };

  const bank = (b = "vt") => bankFuer(aufgaben(), b);
  const ZU_WENIG = "Auf dem Server sind noch zu wenige Auswahlfragen";
  const verschiedene = (berufe) => [...new Set(Object.values(berufe))];
  const berufeIn = (s) => (s.gemischt ? verschiedene(s.berufe) : [s.beruf || "vt"]);
  const fragenFuer = (s, k) => (s.fragenJe ? s.fragenJe[s.berufe[k]] : s.fragen);
  const themenFuer = (s, ohne = []) => (s.gemischt ? gemeinsameThemen(aufgaben(), berufeIn(s), { ohne, zufall }) : duellThemen(bank(s.beruf), { ohne, zufall }));
  const gemischteFragen = (s) => {
    const alle = aufgaben(), bs = berufeIn(s), ohne = bekannt(s.spieler);
    if (s.art === "rennen") s.fragenJe = vieleJeBeruf(alle, bs, 50, { ohne, zufall, schwierigkeit });
    else if (s.art === "stimmt") s.fragenJe = aussagenJeBeruf(alle, bs, 40, { ohne, zufall, schwierigkeit });
    else if (s.art === "leiter") {
      s.fragenJe = Object.fromEntries(bs.map((b) => [b, leiterFragen(bank(b), { ohne, zufall, schwierigkeit })]));
      const n = Math.min(...Object.values(s.fragenJe).map((l) => l.length)); // gleich viele Sprossen für alle
      for (const b of bs) s.fragenJe[b] = s.fragenJe[b].slice(0, n);
    }
    else if (s.art === "ko") s.fragen = gemeinsameFragen(alle, bs, RUNDEN * FRAGEN, { ohne, zufall });
    if (Object.values(s.fragenJe || {}).some((l) => l.length < 3)) throw fehler(409, ZU_WENIG);
  };
  // berufe: { konto: beruf }, wenn er schon feststeht (K.-o.-Runde)
  const anlegen = (art, von, spieler, { berufe = Object.fromEntries(spieler.map((id) => [id, beruf(id)])), ...extra } = {}) => {
    const gemischt = verschiedene(berufe).length > 1;
    const s = { id: neueId("s"), art, ...(gemischt ? { gemischt, berufe } : { beruf: verschiedene(berufe)[0] }), von, spieler, stand: "laeuft", erstellt: uhr().toISOString(), bis: inMs(FRIST[art] || FRIST.spiel), ergebnisse: {}, gestartet: {}, ...extra };
    const b = bank(s.beruf), ohne = bekannt(spieler);
    if (art === "blitzduell") { s.runden = []; s.themen = themenFuer(s); if (!s.themen.length) throw fehler(409, ZU_WENIG); }
    else if (art === "brett") {
      for (const x of berufeIn(s)) if (brettFragen(bank(x)).length < 3) throw fehler(409, ZU_WENIG);
      s.brett = neuesBrett(spieler);
    }
    else if (gemischt) gemischteFragen(s);
    else if (art === "rennen") s.fragen = vieleFragen(b, 50, { ohne, zufall });
    else if (art === "stimmt") s.fragen = aussagen(b, 40, { ohne, zufall });
    else if (art === "leiter") s.fragen = leiterFragen(b, { ohne, zufall, schwierigkeit });
    else if (art === "ko") {
      const themen = duellThemen(b, { n: RUNDEN, zufall });
      s.fragen = themen.flatMap((lf) => duellFragen(b, lf, { n: FRAGEN, ohne, zufall }));
    }
    if (s.fragen && s.fragen.length < 3) throw fehler(409, ZU_WENIG);
    spiele[s.id] = s;
    return s;
  };

  const gegnerPruefen = (k, liste, max) => {
    const ids = [...new Set(Array.isArray(liste) ? liste.filter((x) => typeof x === "string") : [])];
    if (!ids.length) throw fehler(400, "Wähle mindestens eine Person");
    if (ids.length + 1 > max) throw fehler(400, max === 2 ? "Das geht nur zu zweit" : `Höchstens ${max} Personen`);
    if (ids.some((id) => !sindFreunde(k, id) || !konto(id))) throw fehler(403, "Das geht nur mit Freunden");
    return ids;
  };
  const offeneVon = (k) => [...Object.values(spiele).filter((s) => s.von === k && s.stand === "laeuft" && !s.turnier), ...Object.values(turniere).filter((t) => t.von === k && t.stand !== "fertig")].length;
  const herausfordern = (k, b) => {
    const a = Object.hasOwn(ARTEN, String(b.art)) && b.art !== "ko" ? ARTEN[b.art] : null;
    if (!a) throw fehler(400, "Unbekanntes Spiel");
    const ids = gegnerPruefen(k, b.gegner, a.max);
    if (offeneVon(k) >= MAX.offen) throw fehler(429, "Du hast schon viele offene Spiele. Spiel erst ein paar zu Ende.");
    const s = anlegen(b.art, k, [k, ...ids]);
    sichereSpiele();
    for (const id of ids) melde("spiel-neu", id, { gegner: name(k), spielname: a.name });
    return spielAnsicht(s, k);
  };

  const meins = (id, k) => {
    const s = Object.hasOwn(spiele, id) ? spiele[id] : null;
    if (!s || !s.spieler.includes(k)) throw fehler(404, "Spiel nicht gefunden");
    return s;
  };
  const laeuft = (s) => { if (s.stand !== "laeuft") throw fehler(409, "Dieses Spiel ist schon vorbei"); };
  // Bin ich dran? Im Blitzduell abwechselnd, sonst jede Person einmal
  const binDran = (s, k) => {
    if (s.stand !== "laeuft" || !s.spieler.includes(k) || abgelehnt(s, k)) return false;
    if (s.art === "blitzduell") return (dran(s) || {}).konto === k;
    if (s.art === "brett") return s.brett.dran === k;
    return !s.ergebnisse[k];
  };

  const spielAnsicht = (s, k) => {
    const d = s.art === "blitzduell" && s.stand === "laeuft" ? dran(s) : null;
    const fertig = s.stand !== "laeuft";
    const zeigen = fertig || !!s.ergebnisse[k]; // fremde Ergebnisse erst, wenn man selbst gespielt hat
    const erg = (id) => {
      if (s.art === "blitzduell") return duellStand(s, id);
      if (s.art === "brett") return { punkte: s.brett.spieler[id].feld, richtig: s.brett.spieler[id].richtig };
      const e = s.ergebnisse[id];
      return e && (zeigen || id === k) ? { punkte: e.punkte, richtig: e.richtig, sek: e.sek, ...(e.versuche ? { versuche: e.versuche } : {}), ...(e.geschafft !== undefined ? { geschafft: e.geschafft } : {}) } : null;
    };
    return {
      id: s.id, art: s.art, name: ARTEN[s.art].name, stand: s.stand, von: name(s.von), vonMir: s.von === k, bis: s.bis, erstellt: s.erstellt, ...(s.ende ? { ende: s.ende } : {}),
      dran: binDran(s, k), ...(d && d.konto === k ? { tun: d.tun, ...(d.tun === "thema" ? { themen: s.themen } : {}) } : {}),
      ...(s.turnier ? { turnier: s.turnier } : {}), ...(s.gemischt ? { gemischt: true } : {}),
      spieler: s.spieler.map((id) => ({ name: name(id), ich: id === k, gespielt: s.art === "blitzduell" ? s.runden.some((r) => r.antworten[id]) : s.art === "brett" ? s.brett.spieler[id].wuerfe > 0 : !!s.ergebnisse[id], abgelehnt: abgelehnt(s, id), sieger: (s.sieger || []).includes(id), ...bild(k, id), ...(erg(id) ? { ergebnis: erg(id) } : {}) })),
      ...(s.art === "brett" ? { brett: brettAnsicht(s.brett, s.spieler, k) } : {}),
      ...(s.art === "blitzduell" ? {
        runden: s.runden.map((r, i) => ({ lf: r.lf, gewaehlt: waehlt(s, i) === k, ich: (r.antworten[k] || []).map((a) => a.ok), gegner: r.antworten[k] || fertig ? (r.antworten[s.spieler.find((x) => x !== k)] || []).map((a) => a.ok) : [] })),
      } : {}),
    };
  };
  // Punkte der Gegenseite im Blitzduell nur aus Runden, die man selbst schon gespielt hat
  const ohneVorgriff = (a, s, k) => {
    if (s.art !== "blitzduell" || s.stand !== "laeuft") return a;
    const gegner = s.spieler.find((x) => x !== k);
    const punkte = s.runden.filter((r) => r.antworten[k]).flatMap((r) => r.antworten[gegner] || []).filter((x) => x.ok).length;
    return { ...a, spieler: a.spieler.map((p) => (p.ich ? p : { ...p, ergebnis: { punkte, richtig: punkte } })) };
  };
  const zeige = (s, k) => ohneVorgriff(spielAnsicht(s, k), s, k);

  const themaWaehlen = (s, k, lf) => {
    laeuft(s);
    const d = s.art === "blitzduell" ? dran(s) : null;
    if (!d || d.konto !== k || d.tun !== "thema") throw fehler(409, "Du bist gerade nicht dran");
    if (!s.themen.includes(lf)) throw fehler(400, "Dieses Thema steht nicht zur Wahl");
    const ohne = bekannt(s.spieler, new Set(s.runden.flatMap((r) => r.fragen.map(schluessel))));
    s.runden.push({ lf, fragen: s.gemischt ? gemeinsameFragen(aufgaben(), berufeIn(s), FRAGEN, { bereich: lf, ohne, zufall }) : duellFragen(bank(s.beruf), lf, { n: FRAGEN, ohne, zufall }), antworten: {} });
    s.themen = [];
    s.bis = inMs(FRIST.spiel);
    sichereSpiele();
    return start(s, k);
  };
  // Fragen holen. Mehrfach möglich (App neu geladen), gewertet wird einmal.
  const start = (s, k) => {
    laeuft(s);
    if (s.art === "brett") throw fehler(409, "Dafür ist deine App zu alt. Lade sie neu."); // neue Apps rufen start hier nicht auf
    if (!binDran(s, k)) throw fehler(409, "Du bist gerade nicht dran");
    if (s.art === "blitzduell") {
      const d = dran(s);
      if (d.tun === "thema") return { spiel: zeige(s, k), sek: SEK.blitzduell };
      return { spiel: zeige(s, k), runde: s.runden.length, sek: SEK.blitzduell, fragen: s.runden[s.runden.length - 1].fragen };
    }
    if (!s.gestartet[k]) { s.gestartet[k] = uhr().toISOString(); sichereSpiele(); }
    if (s.art === "fachwort") return { spiel: zeige(s, k), wort: s.id, versuche: VERSUCHE };
    if (s.art === "waben") return { spiel: zeige(s, k), wort: s.id, sek: SEK.waben };
    return { spiel: zeige(s, k), sek: SEK[s.art], fragen: fragenFuer(s, k) };
  };
  const antworten = (s, k, b) => {
    if (s.art === "brett") return brettZug(s, k, "antworten", b);
    laeuft(s);
    if (!binDran(s, k)) throw fehler(409, "Du hast schon gespielt");
    if (s.art === "blitzduell") {
      if (dran(s).tun !== "antworten") throw fehler(409, "Wähle zuerst ein Thema");
      const r = s.runden[s.runden.length - 1];
      r.antworten[k] = rundeWerten(r.fragen, b.antworten, b.sek);
      merke([k], gesehenIn({ ...s, runden: [r] }, k));
      const d = dran(s);
      if (d && d.tun === "thema") s.themen = themenFuer(s, s.runden.map((x) => x.lf));
      s.bis = inMs(FRIST.spiel);
      if (d && d.konto !== k) melde("spiel-dran", d.konto, { gegner: name(k), spielname: ARTEN[s.art].name });
    } else {
      const e = werten({ art: s.art, fragen: fragenFuer(s, k) }, b);
      if (!e) throw fehler(400, "Antworten fehlen");
      // Die Zeit kommt aus der App, aber nie länger als seit dem Start
      const seit = s.gestartet[k] ? (ms() - new Date(s.gestartet[k]).getTime()) / 1000 + 5 : Infinity;
      s.ergebnisse[k] = { ...e, sek: Math.min(e.sek, Math.max(1, Math.round(seit))), am: uhr().toISOString(), ...(Array.isArray(b.antworten) ? { beantwortet: b.antworten.length } : {}) };
      merke([k], gesehenIn(s, k));
    }
    pruefen(s);
    sichereSpiele();
    return zeige(s, k);
  };
  const ablehnen = (s, k) => {
    laeuft(s);
    if (s.ergebnisse[k]) throw fehler(409, "Du hast schon gespielt");
    s.abgelehnt = [...new Set([...(s.abgelehnt || []), k])];
    pruefen(s);
    sichereSpiele();
    return { ok: true };
  };

  // ---- K.-o.-Turnier ----
  const dabei = (t) => Object.keys(t.eingeladen).filter((id) => t.eingeladen[id] === "dabei" && konto(id));
  // Der Beruf steht mit der Zusage fest, ein Wechsel danach ändert nichts mehr. Runden von vor 0.19.0 haben einen für alle.
  const turnierBeruf = (t, id) => (t.berufe && t.berufe[id]) || t.beruf || "vt";
  // Reichen die Fragen für jede mögliche Paarung?
  const turnierPruefen = (berufe) => {
    for (const b of berufe) if (vieleFragen(bank(b), 9, { zufall }).length < 9) throw fehler(409, ZU_WENIG);
    for (const b of berufe) for (const c of berufe) if (b < c && gemeinsameFragen(aufgaben(), [b, c], 9, { zufall }).length < 9) throw fehler(409, ZU_WENIG);
  };
  const paarungen = (t) => {
    const r = t.baum[t.baum.length - 1];
    for (const m of r) {
      if (m.fertig) continue;
      const s = anlegen("ko", t.von, [m.a, m.b], { turnier: t.id, berufe: { [m.a]: turnierBeruf(t, m.a), [m.b]: turnierBeruf(t, m.b) } });
      m.spiel = s.id;
      if (t.baum.length > 1) for (const [x, y] of [[m.a, m.b], [m.b, m.a]]) melde("spiel-neu", x, { gegner: name(y), spielname: "Die nächste K.-o.-Runde" });
    }
  };
  const turnierStarten = (t) => {
    const l = dabei(t);
    if (l.length < 2) { t.stand = "fertig"; t.sieger = null; t.abgesagt = true; t.ende = uhr().toISOString(); return; }
    t.stand = "laeuft";
    t.baum = [ersteRunde(mische(l, zufall))];
    paarungen(t);
    for (const id of l) if (id !== t.von) melde("spiel-dran", id, { gegner: name(t.von), spielname: "Eine K.-o.-Runde" });
  };
  function turnierWeiter(t) {
    if (t.stand !== "laeuft") return;
    for (const m of t.baum[t.baum.length - 1]) {
      if (m.fertig) continue;
      const s = spiele[m.spiel];
      if (s && s.stand === "laeuft") return;
      m.fertig = true;
      m.sieger = (s && s.sieger && s.sieger[0]) || null;
    }
    let r = t.baum[t.baum.length - 1];
    // Runden, in denen nur Freilose übrig sind, gleich überspringen
    while (r.length > 1 && r.every((m) => m.fertig)) { r = naechsteRunde(r); t.baum.push(r); }
    if (r.every((m) => m.fertig)) {
      t.stand = "fertig"; t.sieger = r[0].sieger; t.ende = uhr().toISOString();
      if (t.sieger) zaehle([t.sieger], [t.sieger], "turniere");
    } else paarungen(t);
  }
  const turnierNeu = (k, b) => {
    const ids = gegnerPruefen(k, b.gegner, MAX.turnier);
    if (offeneVon(k) >= MAX.offen) throw fehler(429, "Du hast schon viele offene Spiele. Spiel erst ein paar zu Ende.");
    const t = { id: neueId("t"), berufe: { [k]: beruf(k) }, von: k, stand: "anmeldung", erstellt: uhr().toISOString(), bis: inMs(FRIST.anmeldung), eingeladen: { [k]: "dabei", ...Object.fromEntries(ids.map((id) => [id, "offen"])) }, baum: [] };
    turnierPruefen(new Set([k, ...ids].map(beruf)));
    turniere[t.id] = t;
    sichereSpiele();
    for (const id of ids) melde("spiel-neu", id, { gegner: name(k), spielname: "Eine K.-o.-Runde" });
    return turnierAnsicht(t, k);
  };
  const turnierAntwort = (t, k, tun) => {
    if (t.stand !== "anmeldung") throw fehler(409, "Die Anmeldung ist vorbei");
    if (tun === "starten") {
      if (t.von !== k) throw fehler(403, "Nur wer eingeladen hat, startet die Runde");
      if (dabei(t).length < 2) throw fehler(409, "Es hat noch niemand zugesagt");
      turnierStarten(t);
    } else {
      if (t.von === k && tun === "ablehnen") { t.stand = "fertig"; t.sieger = null; t.abgesagt = true; t.ende = uhr().toISOString(); }
      else {
        if (tun === "annehmen" && t.berufe) {
          turnierPruefen(new Set([...dabei(t).map((id) => turnierBeruf(t, id)), beruf(k)]));
          t.berufe[k] = beruf(k);
        }
        t.eingeladen[k] = tun === "annehmen" ? "dabei" : "nein";
        if (!Object.values(t.eingeladen).includes("offen")) turnierStarten(t);
      }
    }
    sichereSpiele();
    return turnierAnsicht(t, k);
  };
  const turnierMein = (id, k) => {
    const t = Object.hasOwn(turniere, id) ? turniere[id] : null;
    if (!t || !t.eingeladen[k]) throw fehler(404, "K.-o.-Runde nicht gefunden");
    return t;
  };
  const turnierAnsicht = (t, k) => ({
    id: t.id, stand: t.stand, von: name(t.von), vonMir: t.von === k, bis: t.bis, erstellt: t.erstellt, ...(t.ende ? { ende: t.ende } : {}), ...(t.abgesagt ? { abgesagt: true } : {}),
    eingeladen: Object.entries(t.eingeladen).map(([id, st]) => ({ name: name(id), ich: id === k, status: st })), ich: t.eingeladen[k],
    ...(t.stand === "fertig" ? { sieger: t.sieger ? name(t.sieger) : null, gewonnen: t.sieger === k } : {}),
    baum: t.baum.map((r) => r.map((m) => {
      const s = m.spiel && spiele[m.spiel];
      const seite = (id) => (id ? { name: name(id), ich: id === k, sieger: !!m.fertig && m.sieger === id, ...(m.fertig && s && s.ergebnisse[id] ? { punkte: s.ergebnisse[id].punkte } : {}) } : null);
      return { a: seite(m.a), b: seite(m.b), fertig: !!m.fertig, ...(s && binDran(s, k) ? { spiel: s.id } : {}), ...(s && s.stand === "laeuft" ? { bis: s.bis } : {}) };
    })),
  });

  // ---- Tages-Challenge und Wort des Tages ----
  // Je Beruf eigene Fragen und Ergebnisse: „vt“ steht direkt am Tag (wie vor 0.18.0), andere unter berufe
  const tagFuer = (t, b) => (b === "vt" ? t : obj(t.berufe)[b]);
  const tagHeute = (k) => {
    const { datum } = heute(), b = beruf(k);
    const leer = () => ({ fragen: [], ergebnisse: {}, wort: {} });
    const tag = (tage[datum] = tage[datum] || leer());
    if (!tagFuer(tag, b)) tag.berufe = { ...obj(tag.berufe), [b]: leer() };
    const t = tagFuer(tag, b);
    // Neuer Tag, oder Aufgaben kamen erst heute auf den Server
    if (!t.fragen.length && !Object.keys(t.ergebnisse).length) {
      const zuletzt = new Set(Object.values(tage).flatMap((x) => ((tagFuer(x, b) || {}).fragen || []).map(schluessel)));
      t.fragen = tagesFragen(bank(b), { zufall, ohne: zuletzt });
      if (t.fragen.length) sichereSpiele();
    }
    return [datum, t];
  };
  const challenge = (k) => {
    const [datum, t] = tagHeute(k);
    const fr = freundeVon(k);
    const liste = (erg, felder) => (erg[k] ? rangliste(Object.fromEntries([k, ...fr].filter((id) => erg[id]).map((id) => [id, erg[id]]))).map((e) => ({ name: name(e.konto), ich: e.konto === k, ...Object.fromEntries(felder.map((x) => [x, e[x]])) })) : []);
    return {
      tag: datum, fragen: t.fragen, teilnehmer: Object.keys(t.ergebnisse).length, freundeFertig: fr.filter((id) => t.ergebnisse[id]).length,
      ...(t.ergebnisse[k] ? { ich: t.ergebnisse[k] } : {}), liste: liste(t.ergebnisse, ["punkte", "sek"]),
      wort: { versuche: VERSUCHE, freundeFertig: fr.filter((id) => t.wort[id]).length, ...(t.wort[k] ? { ich: t.wort[k] } : {}), liste: liste(t.wort, ["punkte", "versuche", "geschafft", "sek"]) },
    };
  };
  const nurHeute = (b, datum) => { if (b.tag && b.tag !== datum) throw fehler(409, "Der Tag ist vorbei. Heute gibt es neue Aufgaben."); };
  const challengeAntwort = (k, b) => {
    const [datum, t] = tagHeute(k);
    nurHeute(b, datum);
    if (t.ergebnisse[k]) throw fehler(409, "Du hast heute schon mitgemacht");
    if (!t.fragen.length) throw fehler(409, "Heute gibt es noch keine Aufgaben");
    const l = Array.isArray(b.antworten) ? b.antworten : [];
    // Rechenaufgaben prüft die App (sie kennt Werte und Toleranz), Auswahlfragen der Server
    const ok = t.fragen.map((f, i) => (f.rechnen ? l[i] === true : typeof l[i] === "string" && l[i] === f.a));
    const n = Number(b.sek);
    t.ergebnisse[k] = { punkte: ok.filter(Boolean).length, ok, sek: n >= 0 && isFinite(n) ? Math.min(3600, Math.round(n)) : 3600 };
    sichereSpiele();
    return challenge(k);
  };
  const wortAntwort = (k, b) => {
    const [datum, t] = tagHeute(k);
    nurHeute(b, datum);
    if (t.wort[k]) throw fehler(409, "Du hast heute schon geraten");
    t.wort[k] = werten({ art: "fachwort" }, b);
    sichereSpiele();
    return challenge(k);
  };

  // ---- Aufräumen: Fristen, alte Spiele ----
  const aufraeumen = () => {
    let geaendert = false;
    brettNachholen();
    for (const s of Object.values(spiele)) {
      if (s.stand === "laeuft" && new Date(s.bis).getTime() <= ms()) { pruefen(s, true); geaendert = true; }
      const t = s.turnier && turniere[s.turnier];
      if (s.stand !== "laeuft" && !(t && t.stand === "laeuft") && ms() - new Date(s.ende || s.bis).getTime() > BEHALTEN) { delete spiele[s.id]; geaendert = true; }
    }
    for (const t of Object.values(turniere)) {
      if (t.stand === "anmeldung" && new Date(t.bis).getTime() <= ms()) { turnierStarten(t); geaendert = true; }
      if (t.stand === "fertig" && ms() - new Date(t.ende || t.bis).getTime() > BEHALTEN) { delete turniere[t.id]; geaendert = true; }
    }
    const { datum } = heute();
    for (const d of Object.keys(tage)) if (tageZwischen(d, datum) > TAGE_BEHALTEN) { delete tage[d]; geaendert = true; }
    if (geaendert) sichereSpiele();
  };

  const meineSpiele = (k) => Object.values(spiele).filter((s) => s.spieler.includes(k) && !abgelehnt(s, k));
  const alleSpiele = (k) => ({
    spiele: meineSpiele(k).filter((s) => !s.turnier || binDran(s, k)).sort((x, y) => binDran(y, k) - binDran(x, k) || String(y.ende || y.erstellt).localeCompare(String(x.ende || x.erstellt))).map((s) => zeige(s, k)),
    turniere: Object.values(turniere).filter((t) => t.eingeladen[k] && t.eingeladen[k] !== "nein").sort((x, y) => String(y.erstellt).localeCompare(String(x.erstellt))).map((t) => turnierAnsicht(t, k)),
  });
  // Zahl am Symbol: Spiele, in denen man dran ist, Einladungen und Freundschaftsanfragen
  const offen = (k) => meineSpiele(k).filter((s) => binDran(s, k)).length + Object.values(turniere).filter((t) => t.stand === "anmeldung" && t.eingeladen[k] === "offen").length + netz.anfragen.filter((x) => x.an === k && konto(x.von)).length;

  // Werte für die Mitteilungen (Bedingungen und Platzhalter)
  const zusatz = (k) => {
    const ko = meineSpiele(k).filter((s) => s.art === "ko" && binDran(s, k));
    return {
      koOffen: ko.length,
      ...(ko.length ? { gegner: name(ko[0].spieler.find((x) => x !== k)) } : {}),
    };
  };

  // Nach jedem Speichern des Lernstands: Ist das Tagesziel gerade geschafft, erfahren es die Freunde sofort, einmal am Tag.
  // Gemerkt wird auch ohne Erlaubnis, sonst käme beim Einschalten eine verspätete Nachricht.
  const gelernt = (k) => {
    const { datum } = heute();
    if (gelerntAm[k] === datum) return;
    const l = obj(lernstand(k));
    if (!zielGeschafft(spielstand(obj(l.settings), obj(obj(l.lists).days), datum), datum)) return;
    gelerntAm[k] = datum;
    sichereSpiele();
    if (einstellungen(k).zeigen) for (const id of freundeVon(k)) melde("freunde-gelernt", id, { gegner: name(k) });
  };

  const istBereich = (lf) => GEMEINSAM.some((b) => b.id === lf);
  const live = erstelleLive({
    uhr, name,
    beruf,
    // lf: Lernfeld, gemeinsamer Bereich („Ton“) oder leer für alles
    fragenZiehen: (n, lf, berufe, dran, ids) => {
      const ohne = bekannt(ids, dran);
      if (lf && !istBereich(lf)) return vieleFragen(aufgaben(), n, { zufall, lf, ohne });
      if (lf || berufe.length > 1) return gemeinsameFragen(aufgaben(), berufe, n, { zufall, ohne, ...(lf ? { bereich: lf } : {}) });
      return vieleFragen(bank(berufe[0]), n, { zufall, ohne });
    },
    gestellt: merke, // jede aufgelöste Frage
    bild, // für das Siegertreppchen
    berufVon: (lf) => (lf && !istBereich(lf) ? berufVonLf(lf) : null),
    darf: darfBeruf,
    fertig: (l) => { if (l.length > 1 && l[0].punkte > 0) zaehle(l.map((x) => x.id), l.filter((x) => x.punkte === l[0].punkte).map((x) => x.id)); },
  });

  // ---- Auskunft: alles zu einer Person. Von anderen nur der Name, ihre Ergebnisse gehören nicht dazu. ----
  const auskunft = (k) => {
    const meins = (x) => (x && typeof x === "object" && Object.hasOwn(x, k) ? x[k] : undefined);
    const ohneLeere = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
    return {
      freunde: netz.paare.filter((p) => p.a === k || p.b === k).map((p) => ({ name: name(p.a === k ? p.b : p.a), seit: p.am })),
      anfragen: netz.anfragen.filter((x) => x.von === k || x.an === k).map((x) => ({ richtung: x.von === k ? "gesendet" : "bekommen", name: name(x.von === k ? x.an : x.von) })),
      einstellungen: einstellungen(k),
      bilanz: meins(netz.bilanz) || null,
      spiele: Object.values(spiele).filter((s) => s.spieler.includes(k)).map((s) => ohneLeere({
        art: s.art, stand: s.stand, erstellt: s.erstellt, ende: s.ende,
        mit: s.spieler.filter((x) => x !== k).map(name),
        gestartet: meins(s.gestartet), ergebnis: meins(s.ergebnisse), antworten: s.runden ? s.runden.map((r) => meins(r.antworten) || []) : undefined, brett: s.brett ? meins(s.brett.spieler) : undefined,
      })),
      turniere: Object.values(turniere).filter((t) => meins(t.eingeladen)).map((t) => ohneLeere({ art: t.art, stand: t.stand, erstellt: t.erstellt, ende: t.ende, zusage: meins(t.eingeladen) })),
      challenges: Object.entries(tage).flatMap(([tag, x]) => [x, ...Object.values(obj(x.berufe))].map((t) => ohneLeere({ tag, ergebnis: meins(t.ergebnisse), wort: meins(t.wort) }))).filter((t) => t.ergebnis !== undefined || t.wort !== undefined),
      gespielteFragen: Object.fromEntries(Object.entries(obj(gespielt[k])).map(([id, t]) => [id, new Date(t * 1000).toISOString()])),
      tageszielGeschafft: meins(gelerntAm) || null,
    };
  };

  const kontoEntfernen = (k) => {
    delete gelerntAm[k];
    if (gespielt[k]) { delete gespielt[k]; merken(); }
    live.kontoEntfernen(k);
    netz.paare = netz.paare.filter((p) => p.a !== k && p.b !== k);
    netz.anfragen = netz.anfragen.filter((x) => x.von !== k && x.an !== k);
    delete netz.einstellungen[k];
    delete netz.bilanz[k];
    for (const t of Object.values(turniere)) if (t.eingeladen[k] && t.stand === "anmeldung") { if (t.von === k) { t.stand = "fertig"; t.abgesagt = true; t.sieger = null; t.ende = uhr().toISOString(); } else t.eingeladen[k] = "nein"; }
    for (const s of Object.values(spiele)) if (s.stand === "laeuft" && s.spieler.includes(k) && !s.ergebnisse[k]) { s.abgelehnt = [...(s.abgelehnt || []), k]; pruefen(s); }
    for (const t of Object.values(tage).flatMap((x) => [x, ...Object.values(obj(x.berufe))])) { delete t.ergebnisse[k]; delete t.wort[k]; }
    sichereNetz();
    sichereSpiele();
  };

  // ---- Sicherung: Freundschaften, Zustimmungen und Bilanz ziehen mit um, laufende Spiele nicht ----
  const sichere = () => ({ paare: netz.paare, einstellungen: netz.einstellungen, bilanz: netz.bilanz });
  const zusammenfuehren = (q, map) => {
    for (const p of Array.isArray(obj(q).paare) ? q.paare : []) {
      const a = p && map[p.a], b = p && map[p.b];
      if (a && b && a !== b && !sindFreunde(a, b)) netz.paare.push({ a, b, am: String(p.am || uhr().toISOString()).slice(0, 30) });
    }
    for (const [qk, e] of Object.entries(obj(obj(q).einstellungen))) {
      const k = map[qk];
      if (k && !netz.einstellungen[k]) netz.einstellungen[k] = Object.fromEntries(Object.keys(VORGABE).map((x) => [x, typeof obj(e)[x] === "boolean" ? e[x] : VORGABE[x]]));
    }
    // Größerer Wert statt Summe: mehrfaches Einspielen ändert nichts weiter
    for (const [qk, b] of Object.entries(obj(obj(q).bilanz))) {
      const k = map[qk];
      if (k) netz.bilanz[k] = Object.fromEntries(["spiele", "siege", "turniere"].map((x) => [x, Math.max(obj(netz.bilanz[k])[x] || 0, Number.isInteger(obj(b)[x]) && b[x] > 0 ? b[x] : 0)]));
    }
    sichereNetz();
  };

  // r: Pfad hinter /api/lernen
  const behandle = async (req, res, url, r, konto_, { json, lesen }) => {
    const m = req.method, k = konto_.id;
    if (!["freunde", "spiele", "turniere", "challenge", "live"].includes(r[0])) return false;
    aufraeumen();
    const body = async () => obj(await lesen(req));
    const gut = (x) => (json(res, 200, x), true);
    if (r[0] === "freunde") {
      if (r.length === 1 && m === "GET") return gut(uebersicht(k));
      if (r[1] === "suche" && m === "GET") return gut(suche(k, url.searchParams.get("q")));
      if (r[1] === "scoreboard" && m === "GET") return gut(scoreboard(k, url.searchParams.get("art")));
      if (r[1] === "einstellungen" && m === "PUT") return gut(einstellen(k, await body()));
      if (r[1] === "anfragen" && r.length === 2 && m === "POST") return gut(anfragen(k, (await body()).konto));
      if (r[1] === "anfragen" && r.length === 3 && m === "POST") return gut(beantworten(k, r[2], (await body()).annehmen === true));
      if (r[1] === "anfragen" && r.length === 3 && m === "DELETE") { ohneAnfragen(k, r[2]); sichereNetz(); return gut(uebersicht(k)); }
      if (r.length === 2 && m === "GET") return gut(profilSeite(k, r[1]));
      if (r.length === 2 && m === "DELETE") return gut(entfernen(k, r[1]));
    }
    if (r[0] === "challenge") {
      if (r.length === 1 && m === "GET") return gut(challenge(k));
      if (r.length === 1 && m === "POST") return gut(challengeAntwort(k, await body()));
      if (r[1] === "wort" && m === "POST") return gut(wortAntwort(k, await body()));
    }
    if (r[0] === "spiele") {
      if (r.length === 1 && m === "GET") return gut(alleSpiele(k));
      if (r.length === 1 && m === "POST") return gut(herausfordern(k, await body()));
      if (r.length === 2 && m === "GET") { const s = meins(r[1], k); brettGesehen(s, k); return gut(zeige(s, k)); }
      if (r.length === 3 && m === "POST") {
        const b = await body();
        const s = meins(r[1], k);
        if (r[2] === "start") return gut(start(s, k));
        if (r[2] === "thema") return gut(themaWaehlen(s, k, b.lf));
        if (r[2] === "antworten") return gut(antworten(s, k, b));
        if (r[2] === "wuerfeln" || r[2] === "figur") return gut(brettZug(s, k, r[2], b));
        if (r[2] === "ablehnen") return gut(ablehnen(s, k));
      }
    }
    if (r[0] === "turniere") {
      if (r.length === 1 && m === "POST") return gut(turnierNeu(k, await body()));
      if (r.length === 3 && m === "POST" && ["annehmen", "ablehnen", "starten"].includes(r[2])) { await body(); return gut(turnierAntwort(turnierMein(r[1], k), k, r[2])); }
    }
    if (r[0] === "live") {
      if (r.length === 1 && m === "GET") return gut({ anzahl: { min: LIVE.minFragen, max: LIVE.maxFragen, vorgabe: LIVE.fragen }, fragen: fragenZahl(aufgaben(), beruf(k), BERUFE.filter((b) => b === beruf(k) || darfBeruf(k, b))) });
      if (r.length === 1 && m === "POST") return gut(live.erstellen(k, await body()));
      if (r.length === 2 && m === "GET") return gut(live.stand(r[1], k));
      if (r.length === 3 && m === "POST") {
        const b = await body();
        if (r[2] === "beitreten") return gut(live.beitreten(r[1], k, b));
        if (r[2] === "nochmal") return gut(live.nochmal(r[1], k));
        if (r[2] === "starten") return gut(live.starten(r[1], k));
        if (r[2] === "antwort") return gut(live.antworten(r[1], k, b));
        if (r[2] === "verlassen") return gut(live.verlassen(r[1], k));
      }
    }
    return false;
  };

  // Fristen auch ohne Anfragen abarbeiten, damit die nächste K.-o.-Runde pünktlich beginnt
  const timer = takt ? setInterval(() => { try { aufraeumen(); } catch (e) { console.warn(`Freunde: ${e.message}`); } }, 60_000) : null;
  timer?.unref?.();
  const stop = () => { if (timer) clearInterval(timer); };

  return { behandle, sindFreunde, profil, offen, zusatz, gelernt, auskunft, kontoEntfernen, sichere, zusammenfuehren, aufraeumen, stop };
};
