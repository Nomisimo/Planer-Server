// Spielregeln: Wertung, Reihenfolge, Turnierbaum. Ohne Seiteneffekte.
//
// Ein Spiel: { id, art, von, spieler: [konto], stand: "laeuft"|"fertig"|"abgelaufen", erstellt, bis, ergebnisse: { konto: {...} }, sieger: [konto] }
//   blitzduell  abwechselnd: runden: [{ lf, fragen, antworten: { konto: [{ a, ok, sek }] } }], themen: [lf] zur Wahl
//   brett       reihum, Stand in brett (brett.js)
//   alle anderen: fragen, jede Person spielt für sich, Ergebnis { punkte, richtig, sek, … }
export const ARTEN = {
  blitzduell: { name: "Blitzduell", max: 2 },
  rennen: { name: "Letzter im Rennen", max: 20 },
  stimmt: { name: "Stimmt das?", max: 20 },
  leiter: { name: "Karriereleiter", max: 20 },
  fachwort: { name: "Fachwort raten", max: 20 },
  waben: { name: "Wortwabe", max: 20 }, // Buchstaben und Wortliste liegen in der App, alle bekommen dieselben
  brett: { name: "Der Weg zur Show", max: 6 }, // eigene Regeln in brett.js
  ko: { name: "K.-o.-Duell", max: 2 }, // nur im Turnier
};
export const RUNDEN = 3;
export const FRAGEN = 3;
export const SEK = { blitzduell: 20, ko: 20, rennen: 20, leiter: 45, stimmt: 60, waben: 180 }; // je Frage, bei „Stimmt das?“ und Wortwabe für alles
export const SICHER = [8, 4]; // Sprossen, auf die man bei einem Fehler zurückfällt
export const VERSUCHE = 6;

const sekunden = (s, max) => { const n = Number(s); return Number.isFinite(n) && n >= 0 ? Math.min(max, Math.round(n * 10) / 10) : max; };
const richtig = (f, a) => typeof a === "string" && a === f.a;
const fehlerIds = (fragen, ok) => fragen.filter((_, i) => ok[i] === false).map((f) => f.id);

// Antworten einer Person werten. b: was die App schickt. Liefert das Ergebnis oder null, wenn es nicht passt.
export const werten = (spiel, b = {}) => {
  if (spiel.art === "fachwort") {
    const geschafft = b.geschafft === true;
    const versuche = Math.max(1, Math.min(VERSUCHE, Math.round(Number(b.versuche)) || VERSUCHE));
    return { punkte: geschafft ? VERSUCHE + 1 - versuche : 0, versuche, geschafft, sek: sekunden(b.sek, 3600), richtig: geschafft ? 1 : 0 };
  }
  if (spiel.art === "waben") {
    const zahl = (n, max) => (Number.isInteger(n) && n >= 0 ? Math.min(max, n) : null);
    const punkte = zahl(b.punkte, 2000), woerter = zahl(b.woerter, 200);
    if (punkte === null || woerter === null) return null;
    return { punkte: woerter ? punkte : 0, richtig: woerter, sek: SEK.waben };
  }
  const liste = Array.isArray(b.antworten) ? b.antworten.slice(0, spiel.fragen.length) : null;
  if (!liste) return null;
  if (spiel.art === "stimmt") {
    const ok = liste.map((a, i) => a === spiel.fragen[i].stimmt);
    const r = ok.filter(Boolean).length;
    return { punkte: Math.max(0, 2 * r - ok.length), richtig: r, falsch: ok.length - r, sek: SEK.stimmt, fehler: fehlerIds(spiel.fragen, ok) };
  }
  const ok = liste.map((a, i) => richtig(spiel.fragen[i], a));
  const sek = sekunden(b.sek, spiel.fragen.length * (SEK[spiel.art] || 60));
  if (spiel.art === "ko") {
    const r = ok.filter(Boolean).length;
    return { punkte: r, richtig: r, sek, ok, fehler: fehlerIds(spiel.fragen, ok) };
  }
  // Letzter im Rennen und Karriereleiter enden beim ersten Fehler
  const bis = ok.indexOf(false);
  const n = bis < 0 ? ok.length : bis;
  const punkte = spiel.art === "leiter" && bis >= 0 ? SICHER.find((s) => n >= s) || 0 : n;
  return { punkte, richtig: n, sek, fehler: bis < 0 ? [] : [spiel.fragen[bis].id] };
};

// Beste zuerst: mehr Punkte, dann schneller
export const besser = (x, y) => y.punkte - x.punkte || (y.richtig || 0) - (x.richtig || 0) || x.sek - y.sek;
export const rangliste = (ergebnisse) => Object.entries(ergebnisse).map(([konto, e]) => ({ konto, ...e })).sort(besser);
export const siegerVon = (ergebnisse) => {
  const l = rangliste(ergebnisse);
  if (l.length < 2 || !(l[0].punkte || l[0].richtig)) return []; // ohne einen Treffer gewinnt niemand
  return l.filter((e) => besser(e, l[0]) === 0).map((e) => e.konto);
};

// ---- Blitzduell ----
const komplett = (s, r) => s.spieler.every((k) => r.antworten[k]);
export const waehlt = (s, nr) => s.spieler[nr % 2];
// Wer ist dran und womit? { konto, tun: "thema"|"antworten" } oder null, wenn alles gespielt ist
export const dran = (s) => {
  const r = s.runden[s.runden.length - 1];
  if (!r || komplett(s, r)) return s.runden.length >= RUNDEN ? null : { konto: waehlt(s, s.runden.length), tun: "thema" };
  const erster = waehlt(s, s.runden.length - 1);
  return { konto: r.antworten[erster] ? s.spieler.find((k) => k !== erster) : erster, tun: "antworten" };
};
export const rundeWerten = (fragen, antworten, sek) => {
  const l = Array.isArray(antworten) ? antworten : [];
  const s = Array.isArray(sek) ? sek : [];
  return fragen.map((f, i) => ({ ok: richtig(f, l[i]), sek: sekunden(s[i], SEK.blitzduell) }));
};
export const duellStand = (s, konto) => {
  const alle = s.runden.flatMap((r) => r.antworten[konto] || []);
  return { punkte: alle.filter((a) => a.ok).length, richtig: alle.filter((a) => a.ok).length, sek: Math.round(alle.reduce((n, a) => n + a.sek, 0) * 10) / 10 };
};
// Im normalen Duell gibt es bei gleich vielen Punkten ein Unentschieden
export const duellSieger = (s) => {
  const [a, b] = s.spieler.map((k) => duellStand(s, k).punkte);
  return a === b ? [] : [s.spieler[a > b ? 0 : 1]];
};

// ---- K.-o.-Turnier ----
// Erste Runde: Zahl auf 2, 4 oder 8 auffüllen, die fehlenden Plätze sind Freilose
export const ersteRunde = (spieler) => {
  let g = 2;
  while (g < spieler.length) g *= 2;
  const frei = g - spieler.length;
  const l = [...spieler];
  return Array.from({ length: g / 2 }, (_, i) => (i < frei ? { a: l.shift(), b: null } : { a: l.shift(), b: l.shift() })).map(freilos);
};
export const freilos = (m) => (m.a && m.b ? m : { ...m, sieger: m.a || m.b || null, fertig: true });
export const naechsteRunde = (runde) => Array.from({ length: runde.length / 2 }, (_, i) => freilos({ a: runde[2 * i].sieger, b: runde[2 * i + 1].sieger }));
