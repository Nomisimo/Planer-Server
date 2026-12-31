// Werte je Person für die Bedingungen (wenn) und Platzhalter der Mitteilungen. Ohne Seiteneffekte.
// Ein Wert, der sich nicht bestimmen lässt, fehlt (undefined). Eine Bedingung darauf gilt dann als nicht erfüllt.
//
// Serie und Tagesziel rechnen wie die App (src/gamification.js im Klausurplaner). Die gemeinsamen Testfälle
// stehen in test/mitteilungen.test.js hier und in test/gamification-server.test.mjs dort.

import { berufVon, berufVonLf } from "../berufe.js";

export const TAGES_XP = 50; // wie gamification.TAGES_XP in der App
const GRUND_XP = 10;

const obj = (x) => (x && typeof x === "object" && !Array.isArray(x) ? x : {});
const zahl = (x) => (typeof x === "number" && isFinite(x) ? x : 0);

// Datum als JJJJ-MM-TT, plus und minus Tage, ohne Zeitzonen-Fallen (Rechnung in UTC)
const ausKey = (k) => { const [y, m, d] = k.split("-").map(Number); return Date.UTC(y, m - 1, d); };
const zuKey = (t) => new Date(t).toISOString().slice(0, 10);
export const plusTage = (k, n) => zuKey(ausKey(k) + n * 86400_000);
export const tageZwischen = (von, bis) => Math.round((ausKey(bis) - ausKey(von)) / 86400_000);
const KEY = /^\d{4}-\d{2}-\d{2}$/;

// Ortszeit in einer Zeitzone: { datum, minute (seit Mitternacht), wochentag (1 = Montag) }
export const ortszeit = (jetzt, zeitzone) => {
  const t = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: zeitzone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    .formatToParts(jetzt).map((x) => [x.type, x.value]));
  const datum = `${t.year}-${t.month}-${t.day}`;
  const wochentag = ((new Date(ausKey(datum)).getUTCDay() + 6) % 7) + 1;
  return { datum, minute: Number(t.hour) * 60 + Number(t.minute), wochentag };
};
export const zeitzoneOk = (z) => {
  if (typeof z !== "string" || !z || z.length > 64) return false;
  try { new Intl.DateTimeFormat("en", { timeZone: z }); return true; } catch { return false; }
};

// Spielstand wie spielstand() in der App: gespeichert in settings.gamification, sonst aus den Lerntagen
export const spielstand = (settings, days, heute) => {
  const g = obj(settings).gamification;
  if (g && typeof g === "object") return { streak: zahl(g.streak), lastStreakDate: g.lastStreakDate || null, xpTage: obj(g.xpTage) };
  let k = plusTage(heute, -1);
  const letzter = zahl(obj(days[k]).n) > 0 ? k : null;
  let streak = 0;
  while (zahl(obj(days[k]).n) > 0) { streak++; k = plusTage(k, -1); }
  const xpTage = {};
  for (const [tag, d] of Object.entries(obj(days))) xpTage[tag] = zahl(obj(d).ok) * GRUND_XP + Math.max(0, zahl(obj(d).n) - zahl(obj(d).ok)) * 3;
  return { streak, lastStreakDate: letzter, xpTage };
};
// wie aktuelleSerie() in der App
export const serie = (g, heute) => (g.lastStreakDate === heute || g.lastStreakDate === plusTage(heute, -1) ? g.streak : 0);
export const zielGeschafft = (g, heute) => zahl(g.xpTage[heute]) >= TAGES_XP || g.lastStreakDate === heute;

// Fällige Wiederholungen: nur Aufgaben aus dem eigenen Beruf, die im Lernplan sichtbar sind (nicht verborgen, nicht freiwillig)
const faellig = (lists, aufgaben, jetzt, beruf) => {
  const sichtbar = new Set();
  for (const a of Object.values(obj(aufgaben))) if (a && !a.verborgen && !a.zusatz && berufVonLf(a.lf) === beruf) sichtbar.add(a.stateId || a.id);
  for (const id of Object.keys(obj(lists.cards))) sichtbar.add(id);
  let n = 0;
  for (const [id, s] of Object.entries(obj(lists.state))) {
    if (!sichtbar.has(id) || !s || s.hidden || !s.fsrs || !s.fsrs.due) continue;
    if (new Date(s.fsrs.due).getTime() <= jetzt.getTime()) n++;
  }
  return n;
};

// Alle Werte für eine Person. lernstand: { settings, lists }, aufgaben: Aufgaben-Bank des Servers.
export const fakten = ({ jetzt, zeitzone, lernstand, aufgaben = {}, name = "", zusatz = {} }) => {
  const { datum, wochentag } = ortszeit(jetzt, zeitzone);
  const settings = obj(lernstand && lernstand.settings);
  const lists = obj(lernstand && lernstand.lists);
  const days = obj(lists.days);
  const g = spielstand(settings, days, datum);
  const gelernt = Object.keys(days).filter((k) => KEY.test(k) && zahl(obj(days[k]).n) > 0).sort();
  const pruefung = typeof settings.examDay === "string" && KEY.test(settings.examDay) ? settings.examDay : null;
  const f = {
    datum,
    wochentag,
    zielGeschafft: zielGeschafft(g, datum),
    xpHeute: zahl(g.xpTage[datum]),
    heuteGelernt: zahl(obj(days[datum]).n),
    serie: serie(g, datum),
    schutz: settings.antje ? zahl(obj(settings.vorrat).schutz) : 0,
    tageBisPruefung: pruefung ? tageZwischen(datum, pruefung) : undefined,
    tageOhneLernen: gelernt.length ? Math.max(0, tageZwischen(gelernt[gelernt.length - 1], datum)) : undefined,
    faellig: faellig(lists, aufgaben, jetzt, berufVon(lernstand)),
    minuten: zahl(settings.minuten) || 20,
    name: String(name || ""),
    // Freunde und Spiele, siehe freunde/index.js: koOffen, gegner
    ...zusatz,
  };
  return f;
};

// Bekannte Werte: für die Prüfung der Inhalte (Bedingungen und Platzhalter)
export const WERTE = ["datum", "wochentag", "zielGeschafft", "xpHeute", "heuteGelernt", "serie", "schutz", "tageBisPruefung", "tageOhneLernen", "faellig", "minuten", "name", "koOffen", "gegner", "spielname"];

// Bedingung: alle Angaben müssen zutreffen. Fester Wert, Bereich { ab, bis } oder Auswahl { in: [...] }.
export const passt = (wenn, f) => Object.entries(obj(wenn)).every(([k, b]) => {
  const v = f[k];
  if (v === undefined || v === null) return false;
  if (b && typeof b === "object" && !Array.isArray(b)) {
    if (Array.isArray(b.in)) return b.in.includes(v);
    if (b.ab !== undefined && !(v >= b.ab)) return false;
    if (b.bis !== undefined && !(v <= b.bis)) return false;
    return b.ab !== undefined || b.bis !== undefined;
  }
  return v === b;
});

// Platzhalter: {serie} und {tageBisPruefung|Tag|Tage} (Zahl mit Einzahl oder Mehrzahl)
export const fuellen = (text, f) => String(text).replace(/\{(\w+)(?:\|([^|}]*)\|([^|}]*))?\}/g, (m, k, ein, mehr) => {
  const v = f[k];
  if (v === undefined || v === null) return "";
  return ein === undefined ? String(v) : `${v} ${v === 1 ? ein : mehr}`;
});
