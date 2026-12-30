// Prüft die Inhalte der Mitteilungen: Pflichtfelder, bekannte Werte, Platzhalter, Längen, Ziel in der App.
// Gibt eine Liste von Fehlern zurück (leer = in Ordnung). Der Server startet die Mitteilungen nur mit gültigen Inhalten.
import { WERTE } from "./fakten.js";

// Seiten der App, die beim Antippen aufgehen dürfen (Hash hinter /lernen#)
export const ZIELE = [
  "heute", "lernen", "ueben", "klausur", "profil", "themen", "lernfelder", "lexikon", "rechenwege", "statistik", "sammelheft", "freunde", "spiele", "scoreboard",
  "einstellungen/lernplan", "einstellungen/antje", "einstellungen/mitteilungen",
];
export const ID = /^[a-z0-9-]{1,32}$/;
const ZEIT = /^([01]\d|2[0-3]):[0-5]\d$/;
const FELDER = ["id", "titel", "info", "zeit", "ereignis", "zeitWaehlbar", "wenn", "texte", "antje", "ziel", "gueltigMinuten", "wichtig", "nachPruefung", "schalter", "vorgabeAus"];
// Ruhezeit: keine automatischen Mitteilungen von 22 bis 7 Uhr
export const RUHE = { von: 22 * 60, bis: 7 * 60 };
export const inRuhe = (minute) => minute >= RUHE.von || minute < RUHE.bis;
export const minuteAus = (hhmm) => { const [h, m] = hhmm.split(":").map(Number); return h * 60 + m; };
export const zeitOk = (z) => typeof z === "string" && ZEIT.test(z) && !inRuhe(minuteAus(z));

const textFehler = (t, wo) => {
  const f = [];
  if (!t || typeof t !== "object") return [`${wo}: Eintrag fehlt`];
  if (typeof t.titel !== "string" || !t.titel.trim() || t.titel.length > 60) f.push(`${wo}: titel 1 bis 60 Zeichen`);
  if (typeof t.text !== "string" || !t.text.trim() || t.text.length > 160) f.push(`${wo}: text 1 bis 160 Zeichen`);
  for (const m of `${t.titel || ""} ${t.text || ""}`.matchAll(/\{([^}]*)\}/g)) {
    const [name, ...rest] = m[1].split("|");
    if (!WERTE.includes(name) || (rest.length && rest.length !== 2)) f.push(`${wo}: unbekannter Platzhalter {${m[1]}}`);
  }
  return f;
};

export const pruefeInhalt = (e) => {
  const f = [];
  const wo = e && e.id ? `Inhalt ${e.id}` : "Inhalt";
  if (!e || typeof e !== "object") return ["Inhalt fehlt"];
  for (const k of Object.keys(e)) if (!FELDER.includes(k)) f.push(`${wo}: unbekanntes Feld ${k}`);
  if (typeof e.id !== "string" || !ID.test(e.id)) f.push(`${wo}: id nur a-z, 0-9 und Bindestrich, höchstens 32 Zeichen`);
  if (typeof e.titel !== "string" || !e.titel.trim() || e.titel.length > 40) f.push(`${wo}: titel 1 bis 40 Zeichen`);
  if (e.info !== undefined && (typeof e.info !== "string" || e.info.length > 80)) f.push(`${wo}: info höchstens 80 Zeichen`);
  if (e.ereignis === true) { if (e.zeit !== undefined) f.push(`${wo}: entweder zeit oder ereignis`); }
  else if (!zeitOk(e.zeit)) f.push(`${wo}: zeit als HH:MM, nicht zwischen 22 und 7 Uhr`);
  if (e.zeitWaehlbar && e.ereignis) f.push(`${wo}: zeitWaehlbar nur mit zeit`);
  if (!e.wenn || typeof e.wenn !== "object" || Array.isArray(e.wenn)) f.push(`${wo}: wenn fehlt`);
  else for (const [k, b] of Object.entries(e.wenn)) {
    if (!WERTE.includes(k)) f.push(`${wo}: unbekannter Wert ${k} in wenn`);
    const bereich = b && typeof b === "object" && !Array.isArray(b);
    if (bereich && !(Array.isArray(b.in) || b.ab !== undefined || b.bis !== undefined)) f.push(`${wo}: ${k} braucht ab, bis oder in`);
    if (bereich && Object.keys(b).some((x) => !["ab", "bis", "in"].includes(x))) f.push(`${wo}: ${k} kennt nur ab, bis und in`);
    if (!bereich && !["string", "number", "boolean"].includes(typeof b)) f.push(`${wo}: ${k} braucht einen festen Wert oder einen Bereich`);
  }
  if (!Array.isArray(e.texte) || !e.texte.length) f.push(`${wo}: texte fehlen`);
  else e.texte.forEach((t, i) => f.push(...textFehler(t, `${wo}, texte[${i}]`)));
  if (e.antje !== undefined) {
    if (!Array.isArray(e.antje) || !e.antje.length) f.push(`${wo}: antje muss eine Liste sein`);
    else e.antje.forEach((t, i) => f.push(...textFehler(t, `${wo}, antje[${i}]`)));
  }
  if (e.ziel !== undefined && !ZIELE.includes(e.ziel)) f.push(`${wo}: ziel ${e.ziel} ist keine Seite der App`);
  if (e.gueltigMinuten !== undefined && !(Number.isInteger(e.gueltigMinuten) && e.gueltigMinuten >= 5 && e.gueltigMinuten <= 1440)) f.push(`${wo}: gueltigMinuten 5 bis 1440`);
  for (const k of ["zeitWaehlbar", "ereignis", "wichtig", "nachPruefung", "schalter", "vorgabeAus"]) if (e[k] !== undefined && typeof e[k] !== "boolean") f.push(`${wo}: ${k} ist true oder false`);
  return f;
};

export const pruefeInhalte = (liste) => {
  const f = [];
  const ids = new Set();
  for (const e of liste) {
    f.push(...pruefeInhalt(e));
    if (e && ids.has(e.id)) f.push(`Inhalt ${e.id}: id doppelt`);
    if (e) ids.add(e.id);
  }
  return f;
};

// Vorgaben für alles, was ein Eintrag weglassen darf
export const mitVorgaben = (e) => ({ ziel: "heute", gueltigMinuten: 120, zeitWaehlbar: false, wichtig: false, nachPruefung: false, schalter: true, vorgabeAus: false, ereignis: false, info: "", ...e });
