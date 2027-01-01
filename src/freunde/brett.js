// Brettspiel „Der Weg zur Show“ gegen Freunde. Jede Person spielt am eigenen Gerät, wann sie Zeit hat.
// Ohne Seiteneffekte nach außen: Die Funktionen ändern nur den übergebenen Stand.
//
// Die Felder sind auf das Brettbild gezeichnet und müssen zur App passen (src/brettspiel.js dort), ebenso die Reihenfolge der Pannen.
//
// Stand: { dran: konto, nr, zuege: [Zug], frage: null | { nr, …Abzug, wahl? }, benutzt: [ids], spieler: { konto: { figur, feld, wuerfe, richtig, fragen, verpasst, aussetzen? } } }
// Zug:   { nr, wer: konto, art, augen?, von, auf, nach?, karte?, ok?, ausgesetzt?: [konto] }   ohne nach: die Frage ist noch offen
import { auswahl, abzug, bereichVon, zieh, spielbar, schluessel } from "./aufgaben.js";

export const ZIEL = 27;
export const FRAGE_PLUS = 2; // so viele Felder gibt eine richtige Antwort
export const FIGUREN = ["antje", "fisch", "helm", "funk", "angel", "mikro"];
const LEITERN = { 2: 10, 9: 20 };
const KABEL = { 18: 11, 26: 19 };
const FRAGEN = [1, 4, 6, 8, 12, 14, 16, 19, 21, 24];
const PANNE = [7, 15, 23];
const PAUSE = [13, 22];
const PANNEN = [-1, -3, -2, -2, -1, 1]; // Felder je Karte, die Texte hat die App
const ZUEGE = 40; // So viele merkt sich das Spiel, damit die App zeigen kann, was die anderen gemacht haben
// Fragen passend zum Ort: Bereiche aus GEMEINSAM. Im Lager alles, was zu keinem gehört.
const ORTE = [
  { bis: 6, passt: (b) => !b },
  { bis: 15, passt: (b) => b === "Elektrotechnik" },
  { bis: 23, passt: (b) => b === "Ton" },
  { bis: ZIEL, passt: (b) => ["Licht", "Kamera und Video", "Netzwerk"].includes(b) },
];

export const brettFragen = (bank) => Object.values(bank).flatMap(spielbar).filter(auswahl);
const frageFuer = (bank, feld, benutzt, zufall, ohne) => {
  const alle = brettFragen(bank);
  const weg = new Set(benutzt);
  const neu = alle.filter((a) => !weg.has(schluessel(a)));
  const topf = neu.length ? neu : alle;
  const ort = ORTE.find((o) => feld <= o.bis);
  const nah = topf.filter((a) => ort.passt((bereichVon(a) || {}).id));
  const [a] = zieh(nah.length ? nah : topf, 1, zufall, ohne);
  return a ? abzug(a, zufall) : null;
};

export const neuesBrett = (ids) => ({
  dran: ids[0], nr: 0, zuege: [], frage: null, benutzt: [],
  spieler: Object.fromEntries(ids.map((id, i) => [id, { figur: FIGUREN[i], feld: 0, wuerfe: 0, richtig: 0, fragen: 0, verpasst: 0 }])),
});
export const frageOffen = (b) => !!b.frage && b.frage.wahl === undefined;

const neuerZug = (b, z) => {
  const zug = { nr: ++b.nr, wer: b.dran, ...z };
  b.zuege = [...b.zuege, zug].slice(-ZUEGE);
  return zug;
};
// Nächste Person. aktiv: wer noch mitspielt, in Spielreihenfolge. Wer Kaffeepause macht, wird einmal übersprungen.
export const weitergeben = (b, ids, aktiv) => {
  const ausgesetzt = [];
  let i = ids.indexOf(b.dran);
  for (;;) {
    i = (i + 1) % ids.length;
    if (!aktiv.includes(ids[i])) continue;
    const p = b.spieler[ids[i]];
    if (!p.aussetzen) break;
    delete p.aussetzen;
    ausgesetzt.push(ids[i]);
  }
  b.dran = ids[i];
  const z = b.zuege[b.zuege.length - 1];
  if (ausgesetzt.length && z) z.ausgesetzt = ausgesetzt;
};
const setze = (b, zug, nach) => { zug.nach = Math.max(0, Math.min(ZIEL, nach)); b.spieler[zug.wer].feld = zug.nach; };

// ohne: schon in früheren Spielen gestellte Fragen, siehe zieh in aufgaben.js
// Würfeln und ziehen. Bei einer Frage bleibt der Zug offen, sonst ist er hier fertig. Wer so auf ein neues Feld kommt, löst dort nichts mehr aus.
export const wuerfeln = (b, bank, zufall, ohne) => {
  const p = b.spieler[b.dran];
  const augen = 1 + Math.floor(zufall() * 6);
  const auf = Math.min(ZIEL, p.feld + augen);
  const zug = neuerZug(b, { art: "frei", augen, von: p.feld, auf });
  p.wuerfe++; p.verpasst = 0;
  b.frage = null;
  if (auf === ZIEL) zug.art = "ziel";
  else if (LEITERN[auf]) { zug.art = "leiter"; return setze(b, zug, LEITERN[auf]); }
  else if (KABEL[auf]) { zug.art = "kabel"; return setze(b, zug, KABEL[auf]); }
  else if (PANNE.includes(auf)) { zug.art = "panne"; zug.karte = Math.floor(zufall() * PANNEN.length); return setze(b, zug, auf + PANNEN[zug.karte]); }
  else if (PAUSE.includes(auf)) { zug.art = "pause"; p.aussetzen = true; }
  else if (FRAGEN.includes(auf)) {
    const f = frageFuer(bank, auf, b.benutzt, zufall, ohne);
    if (f) {
      zug.art = "frage"; p.feld = auf;
      const x = schluessel(f);
      b.benutzt = b.benutzt.includes(x) ? [x] : [...b.benutzt, x];
      b.frage = { nr: zug.nr, ...f };
      return;
    }
  }
  setze(b, zug, auf);
};
export const beantworten = (b, antwort) => {
  const zug = b.zuege[b.zuege.length - 1];
  const p = b.spieler[zug.wer];
  const ok = antwort === b.frage.a;
  b.frage.wahl = antwort;
  p.fragen++;
  if (ok) p.richtig++;
  zug.ok = ok;
  setze(b, zug, zug.auf + (ok ? FRAGE_PLUS : 0));
};
// Frist vorbei oder ausgestiegen: Zug ohne Wurf, eine offene Frage zählt als nicht geschafft
export const verpassen = (b, art) => {
  const p = b.spieler[b.dran];
  if (frageOffen(b)) { const zug = b.zuege[b.zuege.length - 1]; zug.ok = false; zug.nach = zug.auf; }
  b.frage = null;
  neuerZug(b, { art, von: p.feld, auf: p.feld, nach: p.feld });
  if (art === "verpasst") p.verpasst++;
};
export const gewonnen = (b) => Object.keys(b.spieler).find((k) => b.spieler[k].feld === ZIEL) || null;

// Was eine Person sieht. Die Lösung erst nach der eigenen Antwort, Fragen der anderen gar nicht.
export const brettAnsicht = (b, ids, k) => {
  const nr = (id) => ids.indexOf(id);
  const f = b.frage && b.zuege[b.zuege.length - 1].wer === k ? b.frage : null;
  return {
    nr: b.nr, dran: nr(b.dran), fragt: frageOffen(b),
    spieler: ids.map((id) => { const { figur, feld, wuerfe, richtig, fragen } = b.spieler[id]; return { figur, feld, wuerfe, richtig, fragen }; }),
    zuege: b.zuege.map((z) => ({ ...z, wer: nr(z.wer), ...(z.ausgesetzt ? { ausgesetzt: z.ausgesetzt.map(nr) } : {}) })),
    ...(f ? { frage: { nr: f.nr, id: f.id, lf: f.lf, topic: f.topic, q: f.q, optionen: f.optionen, ...(f.wahl !== undefined ? { wahl: f.wahl, a: f.a } : {}) } } : {}),
  };
};
