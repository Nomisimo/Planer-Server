// Aufgaben für Spiele und Tages-Challenge auswählen. Es kommen nur Aufgaben aus der Bank dran, nichts wird erfunden.
// Ohne Seiteneffekte, zufall ist zum Testen übergebbar.
//
// Im Spiel steht ein Abzug der Aufgabe (Frage, richtige Antwort, gemischte Antworten): So haben alle dieselbe
// Reihenfolge, und eine Korrektur mitten im Spiel ändert die Wertung nicht.
export const mische = (liste, zufall = Math.random) => {
  const l = [...liste];
  for (let i = l.length - 1; i > 0; i--) { const j = Math.floor(zufall() * (i + 1)); [l[i], l[j]] = [l[j], l[i]]; }
  return l;
};

const text = (x) => String(x ?? "");
const sichtbar = (a) => a && !a.verborgen && !a.zusatz && !a.kontext;
const fest = (a) => !a.variablen && !/\{\{/.test(text(a.q) + (a.options || []).join(""));
const auswahl = (a) => sichtbar(a) && a.type === "mc" && fest(a) && Array.isArray(a.options) && a.options.length >= 3 && new Set(a.options).size === a.options.length;

// Kurz genug, um sie unter Zeitdruck zu lesen
export const schnell = (a) => auswahl(a) && text(a.q).length <= 140 && a.options.every((o) => text(o).length <= 70);
export const istZeichen = (a) => auswahl(a) && (a.diagram === "zeichen" || !!a.optionBilder);
export const istRechnung = (a) => sichtbar(a) && a.type === "card" && !!a.calc && !!a.ergebnis;

export const abzug = (a, zufall) => ({ id: a.id, lf: a.lf, topic: a.topic, q: a.q, a: text(a.a), optionen: mische(a.options.map(text), zufall) });
export const zieh = (liste, n, zufall, ohne = new Set()) => {
  const neu = mische(liste.filter((a) => !ohne.has(a.id)), zufall);
  // Zu wenig Neues: mit schon Gesehenem auffüllen
  return [...neu, ...(neu.length < n ? mische(liste.filter((a) => ohne.has(a.id)), zufall) : [])].slice(0, n);
};

const pool = (bank, passt) => Object.values(bank).filter(passt);

// Lernfelder mit genug kurzen Auswahlfragen für ein Duell. Unter 8 Fragen nur, wenn es sonst zu wenig gibt.
export const duellThemen = (bank, { n = 3, ohne = [], zufall = Math.random } = {}) => {
  const zahl = {};
  for (const a of pool(bank, schnell)) if (a.lf) zahl[a.lf] = (zahl[a.lf] || 0) + 1;
  const alle = Object.keys(zahl).filter((lf) => zahl[lf] >= 3);
  const gut = alle.filter((lf) => zahl[lf] >= 8 && !ohne.includes(lf));
  const rest = alle.filter((lf) => !gut.includes(lf)).sort((x, y) => ohne.includes(x) - ohne.includes(y));
  return [...mische(gut, zufall), ...rest].slice(0, n);
};

export const duellFragen = (bank, lf, { n = 3, ohne = new Set(), zufall = Math.random } = {}) =>
  zieh(pool(bank, (a) => schnell(a) && a.lf === lf), n, zufall, ohne).map((a) => abzug(a, zufall));

export const vieleFragen = (bank, n, { ohne = new Set(), zufall = Math.random, lf } = {}) =>
  zieh(pool(bank, (a) => schnell(a) && (!lf || a.lf === lf)), n, zufall, ohne).map((a) => abzug(a, zufall));

// „Stimmt das?“: Frage mit einer Antwort. Etwa jede zweite ist die richtige.
export const aussagen = (bank, n, { zufall = Math.random } = {}) =>
  zieh(pool(bank, (a) => schnell(a) && !a.optionBilder), n, zufall).map((a) => {
    const stimmt = zufall() < 0.5;
    const falsch = a.options.map(text).filter((o) => o !== text(a.a));
    return { id: a.id, lf: a.lf, topic: a.topic, q: a.q, a: text(a.a), gezeigt: stimmt ? text(a.a) : mische(falsch, zufall)[0], stimmt };
  });

// Karriereleiter: von leicht nach schwer. Stufe aus der Aufgabe, gemessene Schwierigkeit (Elo) verfeinert sie.
export const LEITER = 12;
export const leiterFragen = (bank, { zufall = Math.random, schwierigkeit = () => undefined } = {}) => {
  const wert = (a) => {
    const elo = schwierigkeit(a.id);
    const niveau = Number(a.niveau) || 2;
    return Number.isFinite(elo) ? niveau * 0.5 + ((elo - 600) / 400) * 0.5 : niveau;
  };
  const alle = pool(bank, schnell).map((a) => [wert(a), a]);
  const leicht = alle.filter(([w]) => w < 1.5).map(([, a]) => a);
  const mittel = alle.filter(([w]) => w >= 1.5 && w < 2.5).map(([, a]) => a);
  const schwer = alle.filter(([w]) => w >= 2.5).map(([, a]) => a);
  const out = [];
  const nimm = (liste, n) => out.push(...zieh(liste.filter((a) => !out.includes(a)), n, zufall));
  nimm(leicht, 4); nimm(mittel, 5); nimm(schwer, 3);
  if (out.length < LEITER) nimm(alle.map(([, a]) => a), LEITER - out.length);
  return out.sort((x, y) => wert(x) - wert(y)).map((a) => abzug(a, zufall));
};

// Tages-Challenge: drei Auswahlfragen aus verschiedenen Lernfeldern, ein Zeichen, eine Rechenaufgabe.
// Fehlt eine Sorte, kommt eine Auswahlfrage mehr. Rechenaufgaben bekommen eine Startzahl (seed), damit alle dieselben Werte haben.
export const CHALLENGE = 5;
export const tagesFragen = (bank, { zufall = Math.random, ohne = new Set() } = {}) => {
  const zeichen = zieh(pool(bank, (a) => istZeichen(a)), 1, zufall, ohne);
  const rechnen = zieh(pool(bank, istRechnung), 1, zufall, ohne);
  const fragen = zieh(pool(bank, (a) => schnell(a) && !istZeichen(a)), 1000, zufall, ohne);
  const n = CHALLENGE - zeichen.length - rechnen.length;
  const gewaehlt = [];
  for (const a of fragen) if (gewaehlt.length < n && !gewaehlt.some((x) => x.lf === a.lf)) gewaehlt.push(a);
  for (const a of fragen) if (gewaehlt.length < n && !gewaehlt.includes(a)) gewaehlt.push(a);
  return [
    ...[...gewaehlt, ...zeichen].map((a) => abzug(a, zufall)),
    ...rechnen.map((a) => ({ id: a.id, lf: a.lf, topic: a.topic, q: a.q, a: text(a.a), rechnen: true, seed: Math.floor(zufall() * 2 ** 31) })),
  ];
};
