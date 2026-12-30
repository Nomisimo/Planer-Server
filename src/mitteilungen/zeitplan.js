// Wer bekommt jetzt welche Mitteilung? Ohne Seiteneffekte: liefert die Nachrichten, index.js sendet und schreibt.
//
// Regeln (Plan, Abschnitt 4):
//  1. Gerechnet wird in der Zeitzone der Person (die zuletzt gemeldete ihrer Geräte).
//  2. Fällig: Uhrzeit erreicht und höchstens 60 Minuten vorbei.
//  3. Je Inhalt und Person höchstens einmal am Tag (index.js merkt es sich vor dem Senden).
//  4. Höchstens 2 automatische am Tag, wichtige zählen nicht mit. Keine von 22 bis 7 Uhr. Die Reihenfolge der Liste entscheidet.
//  5. Nach dem Prüfungstag nichts mehr, außer der Inhalt hat nachPruefung.
//  6. Ausgeschaltete Inhalte und eigene Uhrzeiten aus settings.mitteilungen.
import { fakten, passt, fuellen, ortszeit, tageZwischen } from "./fakten.js";
import { inRuhe, minuteAus, zeitOk, mitVorgaben } from "./pruefen.js";

export const FENSTER = 60; // Minuten nach der Uhrzeit, in denen ein Inhalt noch fällig ist
export const PRO_TAG = 2;

const obj = (x) => (x && typeof x === "object" && !Array.isArray(x) ? x : {});

// Einstellungen der Person: { aus: [ids], an: [ids], zeiten: { id: "HH:MM" } }
// an gilt nur für Inhalte mit vorgabeAus: Die kommen erst, wenn man sie einschaltet.
export const einstellungen = (settings) => {
  const m = obj(obj(settings).mitteilungen);
  const liste = (l) => (Array.isArray(l) ? l.filter((x) => typeof x === "string") : []);
  return { aus: liste(m.aus), an: liste(m.an), zeiten: obj(m.zeiten) };
};
export const eingeschaltet = (e, eig) => (e.vorgabeAus ? eig.an.includes(e.id) : !eig.aus.includes(e.id));
export const uhrzeit = (e, eig) => (e.zeitWaehlbar && zeitOk(eig.zeiten[e.id]) ? eig.zeiten[e.id] : e.zeit);

// Text wählen: reihum nach Tag, nur Texte, deren Platzhalter alle einen Wert haben (sonst sähe es kaputt aus)
export const textFuer = (e, f, { antje = false } = {}) => {
  const fertig = (t) => {
    const leer = [...`${t.titel} ${t.text}`.matchAll(/\{(\w+)/g)].some((m) => f[m[1]] === undefined || f[m[1]] === null || f[m[1]] === "");
    return leer ? null : { titel: fuellen(t.titel, f), text: fuellen(t.text, f) };
  };
  const tag = tageZwischen("2024-01-01", f.datum);
  for (const liste of antje && e.antje ? [e.antje, e.texte] : [e.texte]) {
    for (let i = 0; i < liste.length; i++) {
      const t = fertig(liste[(tag + i) % liste.length]);
      if (t) return t;
    }
  }
  return null;
};

// gesendet: [{ inhalt, datum, auto, wichtig }] dieser Person (alle Tage, index.js kürzt)
// Liefert [{ inhalt, titel, text, ziel, ablauf, datum, auto, wichtig }]
export const faellige = ({ jetzt, zeitzone, inhalte, lernstand, aufgaben, name, zusatz, gesendet = [] }) => {
  const { datum, minute } = ortszeit(jetzt, zeitzone);
  if (inRuhe(minute)) return [];
  const settings = obj(lernstand && lernstand.settings);
  const eig = einstellungen(settings);
  const f = fakten({ jetzt, zeitzone, lernstand, aufgaben, name, zusatz: zusatz ? zusatz(datum) : {} });
  const heute = gesendet.filter((g) => g.datum === datum);
  let auto = heute.filter((g) => g.auto && !g.wichtig).length;
  const out = [];
  for (const roh of inhalte) {
    const e = mitVorgaben(roh);
    if (e.ereignis || !eingeschaltet(e, eig)) continue;
    const start = minuteAus(uhrzeit(e, eig));
    const vorbei = minute - start;
    if (vorbei < 0 || vorbei > FENSTER) continue;
    if (heute.some((g) => g.inhalt === e.id)) continue;
    if (!e.nachPruefung && f.tageBisPruefung !== undefined && f.tageBisPruefung < 0) continue;
    if (!e.wichtig && auto >= PRO_TAG) continue;
    if (!passt(e.wenn, f)) continue;
    const t = textFuer(e, f, { antje: !!settings.antje });
    if (!t) continue;
    if (!e.wichtig) auto++;
    out.push({ inhalt: e.id, ...t, ziel: e.ziel, ablauf: jetzt.getTime() + Math.max(1, e.gueltigMinuten - vorbei) * 60_000, datum, auto: true, wichtig: e.wichtig });
  }
  return out;
};

// Ereignis (z. B. Test oder neue Meldung): sofort, außer in der Ruhezeit oder wenn ausgeschaltet.
// werte ergänzen die Werte der Person für Bedingung und Platzhalter.
export const ereignis = ({ jetzt, zeitzone, inhalt, lernstand, aufgaben, name, werte = {}, immer = false }) => {
  const e = mitVorgaben(inhalt);
  const { datum, minute } = ortszeit(jetzt, zeitzone);
  const settings = obj(lernstand && lernstand.settings);
  if (!immer && (inRuhe(minute) || !eingeschaltet(e, einstellungen(settings)))) return null;
  const f = { ...fakten({ jetzt, zeitzone, lernstand, aufgaben, name }), ...werte };
  if (!passt(e.wenn, f)) return null;
  const t = textFuer(e, f, { antje: !!settings.antje });
  if (!t) return null;
  return { inhalt: e.id, ...t, ziel: e.ziel, ablauf: jetzt.getTime() + e.gueltigMinuten * 60_000, datum, auto: false, wichtig: e.wichtig };
};
