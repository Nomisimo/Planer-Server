// Super-Admin: Nutzerliste mit Statistik und Geräten, dazu die anonyme Auswertung der ganzen App.
//
// Beides rechnet aus den Lernständen (lists.days: beantwortete Aufgaben je Tag, lists.state: letzte Antwort je Aufgabe),
// geht also auch für die Zeit vor diesem Modul. Neu erfasst werden nur:
//   - Lernzeit: days[tag].sek, schreibt die App
//   - neu gewichtete Aufgaben: nutzung.json { seit, tage: { "JJJJ-MM-TT": { antworten, aufgaben: { id: Änderung der Schwierigkeit } } } }, ohne Konto
//
// Die anonyme Auswertung enthält keine Namen oder Konten und zeigt Zahlen nur, wenn mindestens MIN_PERSONEN dahinterstehen.
import fs from "node:fs";
import path from "node:path";
import { ortszeit, plusTage, spielstand, serie } from "./mitteilungen/fakten.js";
import { avatarVon, lerntage } from "./profil.js";

const TZ = "Europe/Berlin"; // wie bei Freunden: Der Tag gilt für alle gleich
export const MIN_PERSONEN = 3;
export const ZEITRAEUME = { heute: 1, woche: 7, monat: 30 };
const BEHALTEN = 90; // Tage in nutzung.json
const KEY = /^\d{4}-\d{2}-\d{2}$/;

const obj = (x) => (x && typeof x === "object" && !Array.isArray(x) ? x : {});
const pos = (x) => (typeof x === "number" && isFinite(x) && x > 0 ? Math.round(x) : 0);
const FELDER = ["n", "ok", "passe", "neu", "sek"];
const leer = () => ({ n: 0, ok: 0, passe: 0, neu: 0, sek: 0 });

// Ein Tag im Lernstand: n beantwortet, ok davon richtig, passe „Weiß ich nicht“, neu zum ersten Mal, sek Lernzeit
const tagWerte = (d) => {
  const n = pos(obj(d).n);
  return { n, ok: Math.min(n, pos(obj(d).ok)), passe: pos(obj(d).passe), neu: pos(obj(d).fresh), sek: Math.min(86400, pos(obj(d).sek)) };
};
const gelernt = (w) => w.n + w.passe > 0;
const plus = (a, b) => { for (const f of FELDER) a[f] += b[f]; return a; };
const summe = (days, tage) => tage.reduce((s, t) => plus(s, tagWerte(days[t])), leer());
// Die n Tage bis einschließlich bis, ältester zuerst
const fenster = (bis, n) => Array.from({ length: n }, (_, i) => plusTage(bis, i - n + 1));

// Anmeldung: Name des Geräts aus der Browser-Kennung, solange die App keinen eigenen schickt
export const geraetAus = (ua = "") => {
  const os = /iPhone/.test(ua) ? "iPhone" : /iPad/.test(ua) ? "iPad" : /Android/.test(ua) ? "Android" : /Macintosh/.test(ua) ? "Mac" : /Windows/.test(ua) ? "Windows" : /Linux/.test(ua) ? "Linux" : "Unbekanntes Gerät";
  const br = /Electron\//.test(ua) ? "" : /Edg\//.test(ua) ? "Edge" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "";
  return br && os !== "iPhone" && os !== "iPad" ? `${os}, ${br}` : os;
};
export const APP_ARTEN = ["web", "pc", "android"];
export const geraetAngaben = (q) => {
  const name = String(q.get("geraet") || "").replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 40);
  const app = String(q.get("app") || "");
  const art = String(q.get("art") || "");
  return { ...(name ? { name } : {}), ...(/^[\w.-]{1,20}$/.test(app) ? { app } : {}), ...(APP_ARTEN.includes(art) ? { art } : {}) };
};

// konten() → alle Konten, lernstand(id) → { settings, lists }, aufgaben() → Bank, sterne(id) → [1..5],
// anmeldungen(id) und mitteilungen(id) → Geräte ohne Schlüssel und Zieladressen
export const erstelleNutzung = ({ dir, konten, lernstand, aufgaben, sterne, anmeldungen, mitteilungen, uhr = () => new Date() }) => {
  const datei = path.join(dir, "nutzung.json");
  const heute = () => ortszeit(uhr(), TZ);
  let stand;
  try { stand = JSON.parse(fs.readFileSync(datei, "utf8")); } catch { stand = {}; }
  const gewichte = { seit: KEY.test(stand.seit) ? stand.seit : heute().datum, tage: obj(stand.tage) };
  const sichern = () => { const tmp = `${datei}.${process.pid}.tmp`; fs.writeFileSync(tmp, JSON.stringify(gewichte)); fs.renameSync(tmp, datei); };
  if (!KEY.test(stand.seit)) sichern();

  let timer = null;
  const gewichtet = (id, aenderung) => {
    const { datum } = heute();
    const t = (gewichte.tage[datum] = gewichte.tage[datum] || { antworten: 0, aufgaben: {} });
    t.antworten++;
    t.aufgaben[id] = Math.round(((t.aufgaben[id] || 0) + aenderung) * 10) / 10;
    if (timer) return; // gebündelt schreiben wie die Kalibrierung
    timer = setTimeout(() => { timer = null; const ab = plusTage(datum, -BEHALTEN); for (const d of Object.keys(gewichte.tage)) if (d < ab) delete gewichte.tage[d]; sichern(); }, 2000);
    timer.unref?.();
  };
  const stop = () => { if (timer) { clearTimeout(timer); timer = null; sichern(); } };

  const tageVon = (id) => obj(obj(obj(lernstand(id)).lists).days);

  // ---- Nutzer (mit Namen, nur für Super-Admins) ----
  const nutzer = () => {
    const { datum } = heute();
    return konten().map((k) => {
      const l = obj(lernstand(k.id));
      const settings = obj(l.settings), days = tageVon(k.id);
      const alle = Object.keys(days).filter((t) => KEY.test(t) && t <= datum && gelernt(tagWerte(days[t]))).sort();
      const st = sterne(k.id), geraete = anmeldungen(k.id);
      const avatar = avatarVon(settings);
      return {
        id: k.id, name: k.name, rolle: k.rolle, ...(k.super && k.rolle === "admin" ? { super: true } : {}), erstellt: k.erstellt, ...(avatar ? { avatar } : {}),
        zuletztGelernt: alle.length ? alle[alle.length - 1] : null,
        zuletztAktiv: geraete.reduce((a, g) => ((g.zuletzt || "") > a ? g.zuletzt : a), "") || null,
        ...Object.fromEntries(Object.entries(ZEITRAEUME).map(([z, n]) => [z, summe(days, fenster(datum, n))])),
        gesamt: summe(days, alle),
        serie: serie(spielstand(settings, days, datum), datum),
        xp: pos(obj(settings.gamification).xp),
        geuebt: Object.values(obj(obj(l.lists).state)).filter((s) => s && s.fsrs).length,
        sterne: { anzahl: st.length, schnitt: st.length ? Math.round((st.reduce((a, b) => a + b, 0) / st.length) * 10) / 10 : null },
        tage: lerntage(days, datum),
        geraete, mitteilungen: mitteilungen(k.id),
      };
    }).sort((a, b) => a.name.localeCompare(b.name, "de"));
  };

  // ---- Anonyme Auswertung ----
  const gesamtFuer = (alleTage, tage) => {
    const s = leer();
    let personen = 0, mitZeit = 0;
    for (const days of alleTage) {
      const w = summe(days, tage);
      if (!gelernt(w)) continue;
      personen++;
      plus(s, w);
      for (const t of tage) { const d = tagWerte(days[t]); if (d.sek) mitZeit += d.n + d.passe; }
    }
    // zeitAnteil: für welchen Teil der Aufgaben es eine Lernzeit gibt (ältere Apps schicken keine)
    return { personen, ...s, zeitAnteil: s.n + s.passe ? Math.round((mitZeit / (s.n + s.passe)) * 100) / 100 : 0 };
  };
  const gewichteFuer = (tage) => {
    const a = {};
    let antworten = 0;
    for (const t of tage) {
      const g = gewichte.tage[t];
      if (!g) continue;
      antworten += g.antworten;
      for (const [id, d] of Object.entries(g.aufgaben)) a[id] = (a[id] || 0) + d;
    }
    const d = Object.values(a);
    return { aufgaben: d.length, antworten, schwerer: d.filter((x) => x > 0).length, leichter: d.filter((x) => x < 0).length, seit: gewichte.seit };
  };

  // Je Tag. Tage mit weniger als MIN_PERSONEN sind nur markiert. Wäre es genau einer, ließe er sich
  // aus der Summe ausrechnen, deshalb fehlt dann auch der Tag mit den nächstwenigsten Personen.
  const verlauf = (alleTage, tage) => {
    const l = tage.map((tag) => ({ tag, ...gesamtFuer(alleTage, [tag]) }));
    const weg = new Set(l.filter((x) => x.personen > 0 && x.personen < MIN_PERSONEN).map((x) => x.tag));
    if (weg.size === 1) {
      const naechster = l.filter((x) => x.personen >= MIN_PERSONEN).sort((a, b) => a.personen - b.personen || a.n - b.n)[0];
      if (naechster) weg.add(naechster.tag);
    }
    return l.map((x) => (weg.has(x.tag) ? { tag: x.tag, verdeckt: true } : { tag: x.tag, n: x.n, ok: x.ok, passe: x.passe, sek: x.sek }));
  };

  // Je Lernfeld: Aufgaben, deren letzte Antwort im Zeitraum liegt, und ob sie richtig war (jede Aufgabe je Person einmal)
  const lernfelder = (staende, tage) => {
    const lfVon = new Map();
    for (const a of Object.values(aufgaben())) if (a && a.lf) lfVon.set(a.stateId || a.id, a.lf);
    const jetzt = uhr();
    const ab = jetzt.getTime() - heute().minute * 60_000 - (tage.length - 1) * 86400_000;
    const f = {};
    staende.forEach((l, i) => {
      for (const [id, s] of Object.entries(obj(obj(l.lists).state))) {
        const lf = s && s.fsrs && s.last && s.lastRating && lfVon.get(id);
        if (!lf || !(new Date(s.last).getTime() >= ab)) continue;
        const x = (f[lf] = f[lf] || { lf, n: 0, ok: 0, wer: new Set() });
        x.n++;
        if (s.lastRating >= 3) x.ok++;
        x.wer.add(i);
      }
    });
    return Object.values(f).filter((x) => x.wer.size >= MIN_PERSONEN).map(({ lf, n, ok }) => ({ lf, n, ok })).sort((a, b) => a.ok / a.n - b.ok / b.n || b.n - a.n);
  };

  const auswertung = (zeitraum) => {
    const n = Object.hasOwn(ZEITRAEUME, String(zeitraum)) ? ZEITRAEUME[zeitraum] : 0;
    if (!n) throw Object.assign(new Error("Zeitraum muss heute, woche oder monat sein"), { status: 400 });
    const { datum } = heute();
    const tage = fenster(datum, n);
    const staende = konten().map((k) => obj(lernstand(k.id)));
    const alleTage = staende.map((l) => obj(obj(l.lists).days));
    const kopf = { zeitraum, von: tage[0], bis: datum, min: MIN_PERSONEN };
    const jetzt = gesamtFuer(alleTage, tage);
    if (jetzt.personen < MIN_PERSONEN) return { ...kopf, zuWenige: true };
    const davor = fenster(plusTage(datum, -n), n);
    const vorher = gesamtFuer(alleTage, davor);
    return {
      ...kopf, gesamt: jetzt,
      vorher: vorher.personen < MIN_PERSONEN ? null : { ...vorher, gewichtet: davor[0] >= gewichte.seit ? gewichteFuer(davor).aufgaben : null },
      gewichtet: gewichteFuer(tage),
      verlauf: n > 1 ? verlauf(alleTage, tage) : [],
      lernfelder: lernfelder(staende, tage),
    };
  };

  return { gewichtet, nutzer, auswertung, stop };
};
