// Profil einer Person, wie andere es sehen: Profilbild und Lerntage aus dem Lernstand.
// avatar (settings.avatar) sind nur kurze Kennungen je Feld, gezeichnet wird in der App (src/antje/designer.js).
import { plusTage } from "./mitteilungen/fakten.js";

export const FELDER = ["fell", "augen", "mund", "detail", "kopf", "kopfFarbe", "oberteil", "oberteilFarbe", "brille", "haende", "grund"];
export const WOCHEN = 10;

const obj = (x) => (x && typeof x === "object" && !Array.isArray(x) ? x : {});

// Nur bekannte Felder mit kurzen Kennungen, sonst null (die App zeigt dann die Standard-Antje)
export const avatarVon = (settings) => {
  const a = obj(obj(settings).avatar);
  const l = FELDER.filter((f) => Object.hasOwn(a, f) && typeof a[f] === "string" && /^[a-z0-9-]{1,20}$/.test(a[f])).map((f) => [f, a[f]]);
  return l.length ? Object.fromEntries(l) : null;
};

// Beantwortete Aufgaben je Tag, nur Tag und Anzahl: { "JJJJ-MM-TT": { n } }
export const lerntage = (days, heute) => {
  const ab = plusTage(heute, -7 * WOCHEN);
  return Object.fromEntries(Object.entries(obj(days))
    .filter(([t, d]) => /^\d{4}-\d\d-\d\d$/.test(t) && t > ab && t <= heute && Number(obj(d).n) > 0 && isFinite(obj(d).n))
    .map(([t, d]) => [t, { n: Math.round(Number(d.n)) }]));
};
