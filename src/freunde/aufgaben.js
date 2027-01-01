// Aufgaben für Spiele und Tages-Challenge auswählen. Es kommen nur Aufgaben aus der Bank dran, nichts wird erfunden.
// Ohne Seiteneffekte, zufall ist zum Testen übergebbar.
//
// Im Spiel steht ein Abzug der Aufgabe (Frage, richtige Antwort, gemischte Antworten): So haben alle dieselbe
// Reihenfolge, und eine Korrektur mitten im Spiel ändert die Wertung nicht.
import { berufVonLf } from "../berufe.js";

export const mische = (liste, zufall = Math.random) => {
  const l = [...liste];
  for (let i = l.length - 1; i > 0; i--) { const j = Math.floor(zufall() * (i + 1)); [l[i], l[j]] = [l[j], l[i]]; }
  return l;
};

const text = (x) => String(x ?? "");
const sichtbar = (a) => a && !a.verborgen && !a.zusatz && !a.kontext;
const fest = (a) => !a.variablen && !/\{\{/.test(text(a.q) + (a.options || []).join(""));
export const auswahl = (a) => sichtbar(a) && a.type === "mc" && fest(a) && Array.isArray(a.options) && a.options.length >= 3 && new Set(a.options).size === a.options.length;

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

// ---- Verschiedene Berufe in einem Spiel ----
// Technik, die alle Berufe lernen. „themen“: Themen je Lernfeld, geschrieben wie in der App (src/data/curriculum.js dort).
// Die id ist zugleich der Name, den die App anzeigt. WiSo gehört nicht dazu.
export const GEMEINSAM = [
  { id: "Ton", themen: { lf1: ["Audiosignale und Kabel"], lf6: ["Digitalisierung"], lf8: ["Mikrofone und Funk", "Pegel und Dezibel", "Dynamikbearbeitung"], but2: ["Mikrofone und Mischpulte"], but5: ["Abtastrate und Bittiefe", "Dynamik, Filter und Effekte"] } },
  { id: "Licht", themen: { lf1: ["Optik und Scheinwerfertypen"], lf5: ["Lichttechnische Größen", "Leuchtmittel und Farbe", "Lichtgestaltung"], but3: ["3-Punkt-Ausleuchtung"], but6: ["Scheinwerfer und Leuchtmittel", "Lichtrichtungen und Filter"] } },
  { id: "Kamera und Video", themen: { lf6: ["Kamera und Video", "Signalübertragung"], but2: ["Kameraaufbau und Stative", "Weißabgleich und Monitorabgleich", "Video- und Audiopegel"], but3: ["Blende, Belichtung und Schärfentiefe"], but6: ["Kamerakennlinie und Videopegel"], but10: ["Signalverteilung und Streaming"] } },
  { id: "Netzwerk", themen: { lf6: ["Netzwerk"], but4: ["Netzwerkkonfiguration"], but6: ["Netzwerkkomponenten"] } },
  // Netzsysteme (TN, TT, IT) lernt nur die Veranstaltungstechnik
  { id: "Elektrotechnik", themen: { lf1: ["Elektrische Grundgrößen"], lf2: ["Gefahren des Stroms", "Schutzmaßnahmen"], but2: ["Stromversorgung und Schutzklassen"] }, ohne: /\b(TN|TT|IT)-|Netzsystem/ },
];
export const bereichVon = (a) => GEMEINSAM.find((b) => (b.themen[a.lf] || []).includes(a.topic) && !(b.ohne && b.ohne.test(text(a.q) + text(a.a))));

// Reihum aus jeder Liste eine
const reihum = (listen) => {
  const out = [];
  for (let i = 0; listen.some((l) => i < l.length); i++) for (const l of listen) if (i < l.length) out.push(l[i]);
  return out;
};
// Fragen, die alle gleich bekommen: reihum aus den Bereichen und je Bereich abwechselnd aus den Berufen, damit niemand im Vorteil ist
export const gemeinsameFragen = (bank, berufe, n, { bereich, ohne = new Set(), zufall = Math.random } = {}) => {
  const alle = pool(bank, (a) => schnell(a) && berufe.includes(berufVonLf(a.lf)));
  const listen = GEMEINSAM.filter((b) => !bereich || b.id === bereich)
    .map((b) => reihum(mische(berufe, zufall).map((x) => zieh(alle.filter((a) => berufVonLf(a.lf) === x && bereichVon(a) === b), Infinity, zufall)).filter((l) => l.length)));
  const liste = reihum(mische(listen, zufall));
  // Schon gespielte nur, wenn sonst zu wenig da ist
  return [...liste.filter((a) => !ohne.has(a.id)), ...liste.filter((a) => ohne.has(a.id))].slice(0, n).map((a) => ({ ...abzug(a, zufall), lf: bereichVon(a).id }));
};
// Wie viele Fragen gibt es wozu? { "": alle aus dem eigenen Beruf, lf1: …, Ton: … }. Lernfelder und Bereiche zählen über alle sichtbaren Berufe.
export const fragenZahl = (bank, beruf, sichtbare = [beruf]) => {
  const zahl = { "": 0 };
  const plus = (x) => { zahl[x] = (zahl[x] || 0) + 1; };
  for (const a of pool(bank, schnell)) {
    const b0 = berufVonLf(a.lf);
    if (!sichtbare.includes(b0)) continue;
    if (b0 === beruf) plus("");
    if (a.lf) plus(a.lf);
    const b = bereichVon(a);
    if (b) plus(b.id);
  }
  return zahl;
};
// Bereiche zur Wahl im Blitzduell. Jeder Beruf muss dort mindestens eine Frage haben.
export const gemeinsameThemen = (bank, berufe, { n = 3, ohne = [], zufall = Math.random } = {}) => {
  const alle = pool(bank, schnell);
  const da = GEMEINSAM.filter((b) => {
    const l = alle.filter((a) => bereichVon(a) === b).map((a) => berufVonLf(a.lf));
    return l.filter((x) => berufe.includes(x)).length >= 3 && berufe.every((x) => l.includes(x));
  }).map((b) => b.id);
  return [...mische(da.filter((x) => !ohne.includes(x)), zufall), ...mische(da.filter((x) => ohne.includes(x)), zufall)].slice(0, n);
};
// Jeder Beruf bekommt eigene Fragen, aber an jeder Stelle dieselbe Stufe: { vt: [...], but: [...] }. aus: Frage → Abzug
const gleichSchwer = (bank, berufe, n, { passt = schnell, aus, zufall, schwierigkeit }) => {
  const nachStufe = Object.fromEntries(berufe.map((b) => {
    const l = [[], [], []];
    for (const a of mische(pool(bank, (x) => passt(x) && berufVonLf(x.lf) === b), zufall)) l[stufe(a, schwierigkeit)].push(a);
    return [b, l];
  }));
  // So viele je Stufe, wie jeder Beruf hat
  const stufen = mische([0, 1, 2].flatMap((i) => Array(Math.min(...berufe.map((b) => nachStufe[b][i].length))).fill(i)), zufall).slice(0, n);
  return Object.fromEntries(berufe.map((b) => [b, stufen.map((i) => aus(nachStufe[b][i].pop(), zufall))]));
};
export const vieleJeBeruf = (bank, berufe, n, { zufall = Math.random, schwierigkeit } = {}) => gleichSchwer(bank, berufe, n, { aus: abzug, zufall, schwierigkeit });
export const aussagenJeBeruf = (bank, berufe, n, { zufall = Math.random, schwierigkeit } = {}) => gleichSchwer(bank, berufe, n, { passt: alsAussage, aus: aussage, zufall, schwierigkeit });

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
const alsAussage = (a) => schnell(a) && !a.optionBilder;
const aussage = (a, zufall) => {
  const stimmt = zufall() < 0.5;
  const falsch = a.options.map(text).filter((o) => o !== text(a.a));
  return { id: a.id, lf: a.lf, topic: a.topic, q: a.q, a: text(a.a), gezeigt: stimmt ? text(a.a) : mische(falsch, zufall)[0], stimmt };
};
export const aussagen = (bank, n, { zufall = Math.random } = {}) => zieh(pool(bank, alsAussage), n, zufall).map((a) => aussage(a, zufall));

// Karriereleiter: von leicht nach schwer. Stufe aus der Aufgabe, gemessene Schwierigkeit (Elo) verfeinert sie.
export const LEITER = 12;
const schwere = (a, schwierigkeit = () => undefined) => {
  const elo = schwierigkeit(a.id);
  const niveau = Number(a.niveau) || 2;
  return Number.isFinite(elo) ? niveau * 0.5 + ((elo - 600) / 400) * 0.5 : niveau;
};
const stufe = (a, schwierigkeit) => { const w = schwere(a, schwierigkeit); return w < 1.5 ? 0 : w < 2.5 ? 1 : 2; }; // leicht, mittel, schwer
export const leiterFragen = (bank, { zufall = Math.random, schwierigkeit } = {}) => {
  const wert = (a) => schwere(a, schwierigkeit);
  const alle = pool(bank, schnell);
  const [leicht, mittel, schwer] = [0, 1, 2].map((i) => alle.filter((a) => stufe(a, schwierigkeit) === i));
  const out = [];
  const nimm = (liste, n) => out.push(...zieh(liste.filter((a) => !out.includes(a)), n, zufall));
  nimm(leicht, 4); nimm(mittel, 5); nimm(schwer, 3);
  if (out.length < LEITER) nimm(alle, LEITER - out.length);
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
