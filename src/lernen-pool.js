// Prüfungsplaner: Meldungen-Pool, Freigabe und Verlauf.
//
// Jede Änderung an Aufgaben, Lexikon und Moodle-Links landet zuerst als Eintrag im Pool, auch die von Admins.
// Erst wenn ein Admin sie freigibt, gilt sie für alle. Jede freigegebene Änderung kommt in den Verlauf.
//
// Einträge (meldungen.json), Feld „art“:
//   meldung    Hinweis „Stimmt nicht“, mit oder ohne Korrekturvorschlag (aenderung)
//   aufgabe    Änderung einer Aufgabe: aenderung { feld: neuer Wert | null }, basis { feld: Wert beim Einreichen }
//   neu        neue Aufgabe: neu { id, ...Inhalt }
//   verbergen, zeigen
//   import     viele Aufgaben auf einmal, dazu ids zum Verbergen oder Wiederzeigen, Inhalt in pool/<id>.json
//   lexikon    ein Lexikon-Eintrag: lexikon { id, ... } (aus: ausblenden, loeschen: Server-Fassung entfernen)
//   inhalt     ganze Datei für moodle, moodle-but oder nachschlagewerk, Inhalt in pool/<id>.json
// status: offen | frei | abgelehnt | erledigt. „erledigt“ (true/false) bleibt für ältere Apps.
//
// Verlauf (verlauf.jsonl): eine Zeile je freigegebener Änderung,
//   { id, ziel: "aufgabe:<id>" | "lexikon:<id>" | "moodle" | "moodle-but", art, version?, zeit, von, freigabe, notiz, titel, felder: { feld: { alt, neu } } }
import fs from "node:fs";
import path from "node:path";
import { istMoodle } from "./berufe.js";

const MAX_EINTRAEGE = 2000;
const MAX_PAKET = 5000;
const moodleTitel = (name) => (name === "moodle-but" ? "Moodle-Links Bild und Ton" : "Moodle-Links");
const ARTEN = ["meldung", "aufgabe", "neu", "verbergen", "zeigen", "import", "lexikon", "inhalt"];
const SCHALTER = ["verbergen", "zeigen"];
const MIT_PAKET = ["import", "inhalt"];
const LEX_FELDER = ["titel", "fach", "themen", "stichworte", "text", "tabelle", "grafik", "bildtext", "siehe", "quelle", "aus"];

const leer = (x) => (x === undefined || x === null || x === "" ? null : x);
export const wertGleich = (a, b) => JSON.stringify(leer(a)) === JSON.stringify(leer(b));

export const erstellePool = ({ dir, lies, atomar, fehler, neueId, ID, FELDER, saubereAufgabe, nurNebenbei, bank, sichereBank, logKorrektur, kalibrierungWeg, inhaltLesen, inhaltSchreiben, inhaltPruefen }) => {
  const poolDir = path.join(dir, "pool");
  fs.mkdirSync(poolDir, { recursive: true });
  const datei = path.join(dir, "meldungen.json");
  const verlaufDatei = path.join(dir, "verlauf.jsonl");
  const paketDatei = (id) => path.join(poolDir, `${id}.json`);
  let liste = lies(datei, []);
  const sichern = () => atomar(datei, JSON.stringify(liste, null, 1));
  const paketLesen = (e) => {
    const p = lies(paketDatei(e.id), null);
    if (!p) throw fehler(410, "Der Inhalt dieser Meldung ist nicht mehr da");
    return p;
  };
  const jetzt = () => new Date().toISOString();
  const kurz = (s, n = 200) => String(s ?? "").slice(0, n);

  // Platz schaffen: nur abgeschlossene Einträge fallen raus, nie offene.
  const kuerzen = (l) => {
    let zuviel = l.length - MAX_EINTRAEGE;
    return zuviel > 0 ? l.filter((e) => !(e.erledigt && zuviel-- > 0)) : l;
  };
  const einreichen = (e, k) => {
    if (liste.filter((x) => !x.erledigt).length >= MAX_EINTRAEGE) throw fehler(429, "Der Meldungen-Pool ist voll. Ein Admin muss erst aufräumen.");
    const neu = { id: neueId("m"), ...e, von: k.name, vonId: k.id, zeit: jetzt(), status: "offen", erledigt: false };
    liste = kuerzen([...liste, neu]);
    sichern();
    return neu;
  };
  const finde = (id) => {
    const e = liste.find((x) => x.id === id);
    if (!e) throw fehler(404, "Meldung nicht gefunden");
    return e;
  };
  const offen = (id) => {
    const e = finde(id);
    if (e.erledigt) throw fehler(409, "Die Meldung ist schon abgeschlossen");
    return e;
  };

  // ---- Einreichen ----
  const aufgabeVon = (id) => {
    const a = Object.hasOwn(bank().aufgaben, id) ? bank().aufgaben[id] : null;
    if (!a) throw fehler(404, "Aufgabe nicht gefunden");
    return a;
  };
  // Nur die Felder, die sich wirklich ändern, mit ihrem Wert von jetzt (basis)
  const unterschied = (alt, neu, felder = FELDER) => {
    const aenderung = {}, basis = {};
    for (const f of felder) if (!wertGleich(alt[f], neu[f])) { aenderung[f] = leer(neu[f]); basis[f] = leer(alt[f]); }
    return { aenderung, basis };
  };
  // Eine offene Meldung überarbeiten statt eine zweite anzulegen: Wer sie geschickt hat, bleibt stehen.
  const ueberarbeiten = (id, felder, k) => {
    const e = offen(id);
    Object.assign(e, felder);
    delete e.vorschlag;
    if (e.vonId !== k.id) e.bearbeitet = k.name;
    sichern();
    return e;
  };

  const aufgabeAendern = (id, { aufgabe, notiz = "", zuruecksetzen = true, meldung } = {}, k) => {
    const alt = aufgabeVon(id);
    const neu = saubereAufgabe({ ...alt, ...aufgabe });
    const u = unterschied(alt, neu);
    if (!Object.keys(u.aenderung).length) throw fehler(400, "Nichts geändert");
    const e = { art: "aufgabe", aufgabe: id, version: alt.version, q: kurz(alt.q, 300), ...u, notiz: kurz(notiz, 300), zuruecksetzen: !!zuruecksetzen && !nurNebenbei(alt, neu) };
    if (!meldung) return einreichen({ ...e, text: "" }, k);
    if (offen(meldung).aufgabe !== id) throw fehler(400, "Die Meldung gehört zu einer anderen Aufgabe");
    return ueberarbeiten(meldung, e, k);
  };
  const aufgabeNeu = ({ aufgabe, notiz = "", meldung } = {}, k) => {
    const a = saubereAufgabe(aufgabe);
    const alt = meldung ? offen(meldung) : null;
    if (alt && alt.art !== "neu") throw fehler(400, "Die Meldung ist keine neue Aufgabe");
    const id = alt ? alt.aufgabe : typeof aufgabe.id === "string" && ID.test(aufgabe.id) ? aufgabe.id : neueId("s");
    if (Object.hasOwn(bank().aufgaben, id) || liste.some((x) => x !== alt && !x.erledigt && x.art === "neu" && x.aufgabe === id)) throw fehler(409, "Die Aufgaben-ID gibt es schon");
    const e = { art: "neu", aufgabe: id, q: kurz(a.q, 300), neu: { ...a, id }, notiz: kurz(notiz, 300) };
    return alt ? ueberarbeiten(meldung, e, k) : einreichen({ ...e, text: "" }, k);
  };
  const aufgabeSichtbar = (id, zeigen, k, { notiz = "" } = {}) => {
    const a = aufgabeVon(id);
    if (!a.verborgen === zeigen) throw fehler(409, zeigen ? "Die Aufgabe ist schon sichtbar" : "Die Aufgabe ist schon verborgen");
    const art = zeigen ? "zeigen" : "verbergen";
    return liste.find((e) => !e.erledigt && e.art === art && e.aufgabe === id) || einreichen({ art, aufgabe: id, q: kurz(a.q, 300), text: "", notiz: kurz(notiz, 300) }, k);
  };

  // Hinweis von irgendwem. Ein Vorschlag wird gleich in eine Änderung übersetzt, die ein Admin freigeben kann.
  const melden = (b, k) => {
    if (typeof b.aufgabe !== "string" || (!String(b.text || "").trim() && !b.vorschlag)) throw fehler(400, "Aufgabe und Text oder Vorschlag sind Pflicht");
    const t = Object.hasOwn(bank().aufgaben, b.aufgabe) ? bank().aufgaben[b.aufgabe] : null;
    let vorschlag, u;
    if (b.vorschlag && typeof b.vorschlag === "object") {
      const v = b.vorschlag;
      vorschlag = {};
      for (const f of ["q", "a", "erkl", "quelle"]) if (typeof v[f] === "string" && v[f].trim()) vorschlag[f] = v[f].trim().slice(0, 4000);
      if (Array.isArray(v.options)) vorschlag.options = v.options.map((o) => String(o).slice(0, 500)).slice(0, 6);
      if (!Object.keys(vorschlag).length) vorschlag = undefined;
    }
    if (t && vorschlag) u = ausVorschlag(t, vorschlag);
    return einreichen({ art: "meldung", aufgabe: b.aufgabe.slice(0, 80), version: t ? t.version : undefined, q: kurz(b.q || (t && t.q), 300), text: kurz(b.text, 1000), ...(vorschlag ? { vorschlag } : {}), ...(u || {}), zuruecksetzen: true }, k);
  };
  const ausVorschlag = (t, v) => {
    const neu = { ...t };
    for (const f of ["q", "a", "erkl", "quelle"]) if (typeof v[f] === "string" && v[f]) neu[f] = v[f];
    if (t.type === "mc") neu.options = Array.isArray(v.options) && v.options.length > 1 ? v.options : [neu.a, ...t.options.filter((o) => o !== t.a)];
    try {
      const u = unterschied(t, saubereAufgabe(neu));
      return Object.keys(u.aenderung).length ? u : null;
    } catch { return null; }
  };

  // Import-Datei: ein Eintrag für das ganze Paket. Unveränderte Aufgaben kommen gar nicht erst hinein.
  // verbergen, zeigen: ids von Aufgaben, die mit der Freigabe verschwinden oder wieder erscheinen
  const importieren = ({ aufgaben, verbergen, zeigen, notiz = "" } = {}, k) => {
    const schalter = { verbergen, zeigen };
    const mitSchalter = verbergen !== undefined || zeigen !== undefined;
    if (aufgaben === undefined && mitSchalter) aufgaben = [];
    if (!Array.isArray(aufgaben)) throw fehler(400, "aufgaben muss eine Liste sein");
    for (const art of SCHALTER) if (schalter[art] !== undefined && !Array.isArray(schalter[art])) throw fehler(400, `${art} muss eine Liste von ids sein`);
    if (aufgaben.length + SCHALTER.reduce((n, art) => n + (schalter[art] || []).length, 0) > MAX_PAKET) throw fehler(413, `Höchstens ${MAX_PAKET} Aufgaben je Import`);
    const out = { neu: 0, aktualisiert: 0, grafik: 0, unveraendert: 0, fremd: [], fehlerhaft: [] };
    const paket = new Map(), basis = {};
    for (const roh of aufgaben) {
      if (!roh || typeof roh.id !== "string" || !ID.test(roh.id) || paket.has(roh.id)) { out.fehlerhaft.push(roh && roh.id); continue; }
      let a;
      try { a = saubereAufgabe(roh); } catch { out.fehlerhaft.push(roh.id); continue; }
      const art = paketArt(roh.id, a);
      if (art === "gleich") { out.unveraendert++; continue; }
      out[art === "aendern" ? "aktualisiert" : art]++;
      if (art !== "neu") basis[roh.id] = bank().aufgaben[roh.id].geaendert || null;
      paket.set(roh.id, { ...a, id: roh.id });
    }
    const ids = {};
    if (mitSchalter) {
      out.unbekannt = [];
      for (const art of SCHALTER) {
        ids[art] = [...new Set(schalter[art] || [])].filter((id) => {
          const a = typeof id === "string" && Object.hasOwn(bank().aufgaben, id) ? bank().aufgaben[id] : null;
          if (!a) out.unbekannt.push(id);
          return a && schaltet(art, a);
        });
        out[art] = ids[art].length;
      }
      if (ids.verbergen.some((id) => ids.zeigen.includes(id))) throw fehler(400, "Eine Aufgabe steht zugleich unter verbergen und zeigen");
    }
    const n = paket.size + SCHALTER.reduce((x, art) => x + (ids[art] || []).length, 0);
    if (!n) return { ...out, meldung: null };
    // „grafik“ zählt alles, was den Lernstand nicht zurücksetzt: nur Grafik, Quelle oder Verweise geändert
    const zahlen = { neu: out.neu, aktualisiert: out.aktualisiert, grafik: out.grafik, ...(mitSchalter ? { verbergen: out.verbergen, zeigen: out.zeigen } : {}) };
    const e = einreichen({ art: "import", q: `${n} ${n === 1 ? "Aufgabe" : "Aufgaben"} aus einer Datei`, text: "", notiz: kurz(notiz, 300), zahlen }, k);
    atomar(paketDatei(e.id), JSON.stringify({ aufgaben: [...paket.values()], basis, ...ids }));
    return { ...out, meldung: e.id };
  };
  const schaltet = (art, a) => !a.verborgen === (art === "verbergen");
  const paketArt = (id, a) => {
    const alt = Object.hasOwn(bank().aufgaben, id) ? bank().aufgaben[id] : null;
    if (!alt) return "neu";
    if (FELDER.every((f) => wertGleich(alt[f], a[f]))) return "gleich";
    return nurNebenbei(alt, a) ? "grafik" : "aendern";
  };
  // Hat sich die Aufgabe seit dem Hochladen geändert (oder ist die ID inzwischen vergeben)?
  const paketKonflikt = (p, id) => {
    const alt = Object.hasOwn(bank().aufgaben, id) ? bank().aufgaben[id] : null;
    return !!alt && (!Object.hasOwn(p.basis, id) || p.basis[id] !== (alt.geaendert || null));
  };

  // ---- Lexikon ----
  const lexikon = () => {
    const i = inhaltLesen("nachschlagewerk");
    return (i && i.inhalt && Array.isArray(i.inhalt.eintraege) && i.inhalt.eintraege) || [];
  };
  const text = (v, n) => (typeof v === "string" ? v.trim().slice(0, n) : "");
  const texte = (v, n, max = 20) => (Array.isArray(v) ? [...new Set(v.map((x) => text(x, n)).filter(Boolean))].slice(0, max) : []);
  const sauberLexikon = (e) => {
    if (!e || typeof e !== "object" || typeof e.id !== "string" || !ID.test(e.id)) throw fehler(400, "Lexikon-Eintrag braucht eine id (Buchstaben, Ziffern, Punkt, Strich)");
    const titel = text(e.titel, 120);
    if (e.loeschen) return { id: e.id, titel, loeschen: true };
    if (!titel) throw fehler(400, "Lexikon-Eintrag braucht einen Titel");
    if (e.aus) return { id: e.id, titel, aus: true };
    const out = { id: e.id, titel, fach: text(e.fach, 20), stichworte: texte(e.stichworte, 60), text: text(e.text, 20000), quelle: text(e.quelle, 2000) };
    for (const [f, n] of [["themen", 120], ["siehe", 60]]) if (texte(e[f], n).length) out[f] = texte(e[f], n);
    if (e.tabelle && Array.isArray(e.tabelle.kopf) && Array.isArray(e.tabelle.zeilen) && e.tabelle.kopf.length) {
      out.tabelle = { kopf: e.tabelle.kopf.slice(0, 12).map((x) => text(String(x), 80)), zeilen: e.tabelle.zeilen.slice(0, 100).map((z) => (Array.isArray(z) ? z : []).slice(0, 12).map((x) => text(String(x), 500))) };
    }
    if (e.grafik) {
      const g = text(e.grafik, 200_001);
      if (g.length > 200_000 || !/^<svg[\s>]/i.test(g) || /<script|<foreignobject|\son\w+\s*=|javascript:/i.test(g)) throw fehler(400, "Die Grafik ist kein sauberes SVG");
      out.grafik = g;
      if (text(e.bildtext, 300)) out.bildtext = text(e.bildtext, 300);
    }
    if (!out.text && !out.tabelle && !out.grafik) throw fehler(400, "Lexikon-Eintrag braucht Text, Tabelle oder Grafik");
    return out;
  };
  const lexikonAendern = ({ eintrag, notiz = "", meldung } = {}, k) => {
    const neu = sauberLexikon(eintrag);
    const alt = lexikon().find((x) => x.id === neu.id) || null;
    if (neu.loeschen ? !alt : alt && LEX_FELDER.every((f) => wertGleich(alt[f], neu[f]))) throw fehler(400, "Nichts geändert");
    const e = { art: "lexikon", eintrag: neu.id, q: neu.titel || (alt && alt.titel) || neu.id, lexikon: neu, basis: alt, notiz: kurz(notiz, 300) };
    if (!meldung) return einreichen({ ...e, text: "" }, k);
    if (offen(meldung).eintrag !== neu.id) throw fehler(400, "Die Meldung gehört zu einem anderen Eintrag");
    return ueberarbeiten(meldung, e, k);
  };
  const inhaltAendern = (name, inhalt, k, { notiz = "" } = {}) => {
    inhaltPruefen(inhalt);
    const alt = inhaltLesen(name);
    if (alt && wertGleich(alt.inhalt, inhalt)) throw fehler(400, "Nichts geändert");
    const titel = istMoodle(name) ? moodleTitel(name) : "Lexikon-Datei";
    const e = einreichen({ art: "inhalt", name, q: titel, text: "", notiz: kurz(notiz, 300) }, k);
    atomar(paketDatei(e.id), JSON.stringify({ inhalt, basis: (alt && alt.geaendert) || null }));
    return e;
  };

  // ---- Verlauf ----
  const protokoll = (zeilen) => {
    if (zeilen.length) fs.appendFileSync(verlaufDatei, zeilen.map((z) => JSON.stringify(z) + "\n").join(""));
  };
  const zeile = (e, k, z) => ({ id: neueId("v"), zeit: jetzt(), von: e.von, ...(e.bearbeitet ? { bearbeitet: e.bearbeitet } : {}), freigabe: k.name, notiz: e.notiz || e.text || "", meldung: e.id, ...z });
  const felderLog = (u) => Object.fromEntries(Object.keys(u.aenderung).map((f) => [f, { alt: u.basis[f], neu: u.aenderung[f] }]));
  const verlaufZeilen = () => {
    try { return fs.readFileSync(verlaufDatei, "utf8").split("\n").filter(Boolean); } catch { return []; }
  };
  const parse = (z) => { try { return JSON.parse(z); } catch { return null; } };
  const verlauf = (ziel) => {
    const suche = `"ziel":${JSON.stringify(ziel)}`;
    const neu = verlaufZeilen().filter((z) => z.includes(suche)).map(parse).filter((z) => z && z.ziel === ziel);
    if (!ziel.startsWith("aufgabe:")) return neu.reverse();
    // Korrekturen von vor dem Verlauf (bis Server 0.8): nur Notiz, keine Feldwerte
    const id = ziel.slice(8), schon = new Set(neu.map((z) => z.version));
    const frueher = bank().korrekturen.filter((x) => x.id === id && !schon.has(x.version)).map((x) => ({ id: `k${x.version}`, ziel, art: "aendern", version: x.version, zeit: x.zeit, von: x.von, notiz: x.notiz, titel: x.q, frueher: true }));
    return [...frueher, ...neu].sort((a, b) => String(b.zeit).localeCompare(String(a.zeit)));
  };
  // Die letzten Änderungen über alles, ohne die Feldwerte
  const verlaufGesamt = (limit = 200) =>
    verlaufZeilen().slice(-Math.min(1000, Math.max(1, limit))).map(parse).filter(Boolean).reverse()
      .map(({ felder, ...z }) => ({ ...z, felder: Object.keys(felder || {}) }));

  // ---- Freigeben ----
  const schreibeAufgabe = (alt, neu, e, k, zuruecksetzen) => {
    const id = alt.id;
    const inhaltlich = zuruecksetzen && !nurNebenbei(alt, neu);
    const u = unterschied(alt, neu);
    const fertig = { ...alt, version: inhaltlich ? alt.version + 1 : alt.version, geaendert: jetzt(), geaendertVon: e.von };
    for (const f of FELDER) { if (neu[f] === undefined) delete fertig[f]; else fertig[f] = neu[f]; }
    bank().aufgaben[id] = fertig;
    if (inhaltlich) { logKorrektur(fertig, e.notiz || e.text, { name: e.von }); kalibrierungWeg(id); }
    return zeile(e, k, { ziel: `aufgabe:${id}`, art: "aendern", version: fertig.version, zurueckgesetzt: inhaltlich, titel: kurz(fertig.q), felder: felderLog(u) });
  };
  const legeAn = (a, e, k) => {
    bank().aufgaben[a.id] = { ...a, version: 1, geaendert: jetzt(), von: e.von, vonId: e.vonId };
    return zeile(e, k, { ziel: `aufgabe:${a.id}`, art: "neu", version: 1, titel: kurz(a.q) });
  };
  const schalte = (a, art, e, k) => {
    if (art === "verbergen") a.verborgen = true; else delete a.verborgen;
    a.geaendert = jetzt();
    return zeile(e, k, { ziel: `aufgabe:${a.id}`, art, version: a.version, titel: kurz(a.q) });
  };
  const konflikt = () => fehler(409, "Der Inhalt wurde seit dieser Meldung schon geändert. Prüfe den Unterschied und gib sie dann trotzdem frei.");
  const lexZeile = (alt, neu, e, k) => zeile(e, k, {
    ziel: `lexikon:${neu.id}`, art: neu.loeschen ? "loeschen" : neu.aus ? "verbergen" : alt ? "aendern" : "neu", titel: neu.titel || (alt && alt.titel) || neu.id,
    felder: felderLog(unterschied(alt || {}, neu.loeschen ? {} : neu, LEX_FELDER)),
  });

  const freigeben = (id, { trotzdem = false, zuruecksetzen, notiz, auswahl } = {}, k) => {
    const e = offen(id);
    if (typeof notiz === "string") e.notiz = kurz(notiz, 300);
    const zeilen = [];
    let ergebnis = {};
    if (e.art === "import") {
      const p = paketLesen(e);
      const wahl = Array.isArray(auswahl) ? new Set(auswahl) : null;
      ergebnis = { neu: 0, aktualisiert: 0, grafik: 0, ausgelassen: [] };
      for (const roh of p.aufgaben) {
        const art = paketArt(roh.id, roh);
        if (art === "gleich") continue;
        if (wahl ? !wahl.has(roh.id) : paketKonflikt(p, roh.id)) { ergebnis.ausgelassen.push(roh.id); continue; }
        const a = saubereAufgabe(roh);
        zeilen.push(art === "neu" ? legeAn({ ...a, id: roh.id }, e, k) : schreibeAufgabe(bank().aufgaben[roh.id], a, { ...e, notiz: e.notiz || "Neue Fassung aus Import-Datei" }, k, true));
        ergebnis[art === "aendern" ? "aktualisiert" : art]++;
      }
      for (const art of SCHALTER) {
        if (!p[art]) continue;
        ergebnis[art] = 0;
        for (const aid of p[art]) {
          const a = Object.hasOwn(bank().aufgaben, aid) ? bank().aufgaben[aid] : null;
          if (!a || !schaltet(art, a)) continue;
          if (wahl && !wahl.has(aid)) { ergebnis.ausgelassen.push(aid); continue; }
          zeilen.push(schalte(a, art, e, k));
          ergebnis[art]++;
        }
      }
      if (!zeilen.length && ergebnis.ausgelassen.length) throw fehler(400, "Keine Aufgabe ausgewählt");
    } else if (e.art === "neu") {
      if (Object.hasOwn(bank().aufgaben, e.aufgabe)) throw fehler(409, "Die Aufgaben-ID gibt es inzwischen schon");
      zeilen.push(legeAn({ ...saubereAufgabe(e.neu), id: e.aufgabe }, e, k));
    } else if (e.art === "verbergen" || e.art === "zeigen") {
      zeilen.push(schalte(aufgabeVon(e.aufgabe), e.art, e, k));
    } else if (e.art === "lexikon") {
      const alle = lexikon();
      const alt = alle.find((x) => x.id === e.eintrag) || null;
      if (!trotzdem && !wertGleich(alt, e.basis)) throw konflikt();
      const neu = sauberLexikon(e.lexikon);
      const rest = alle.filter((x) => x.id !== neu.id);
      inhaltSchreiben("nachschlagewerk", { eintraege: neu.loeschen ? rest : [...rest, neu] }, k);
      zeilen.push(lexZeile(alt, neu, e, k));
    } else if (e.art === "inhalt") {
      const p = paketLesen(e);
      const alt = inhaltLesen(e.name);
      if (!trotzdem && ((alt && alt.geaendert) || null) !== p.basis) throw konflikt();
      const vorher = new Map(lexikon().map((x) => [x.id, x]));
      inhaltSchreiben(e.name, p.inhalt, k);
      if (istMoodle(e.name)) zeilen.push(zeile(e, k, { ziel: e.name, art: "aendern", titel: moodleTitel(e.name), felder: { moodle: { alt: (alt && alt.inhalt) || null, neu: p.inhalt } } }));
      else {
        for (const n of lexikon()) {
          const a = vorher.get(n.id) || null;
          if (!wertGleich(a, n)) zeilen.push(lexZeile(a, n, e, k));
          vorher.delete(n.id);
        }
        for (const a of vorher.values()) zeilen.push(lexZeile(a, { id: a.id, loeschen: true }, e, k));
      }
    } else {
      const alt = aufgabeVon(e.aufgabe);
      // Meldungen von vor dem Pool haben nur einen Vorschlag
      const u = e.aenderung ? e : e.vorschlag ? ausVorschlag(alt, e.vorschlag) : null;
      if (!u) throw fehler(400, "Diese Meldung enthält keine Änderung zum Freigeben");
      const geaendert = e.basis ? Object.keys(e.basis).some((f) => !wertGleich(alt[f], e.basis[f])) : e.version !== undefined && e.version !== alt.version;
      if (geaendert && !trotzdem) throw konflikt();
      const neu = saubereAufgabe({ ...alt, ...u.aenderung });
      zeilen.push(schreibeAufgabe(alt, neu, e, k, zuruecksetzen === undefined ? e.zuruecksetzen !== false : !!zuruecksetzen));
    }
    if (zeilen.some((z) => z.ziel.startsWith("aufgabe:"))) { bank().stand++; sichereBank(); }
    protokoll(zeilen);
    schliessen(e, "frei", k);
    return { meldung: e, ...ergebnis };
  };
  const schliessen = (e, status, k, grund) => {
    Object.assign(e, { status, erledigt: true, entschieden: { von: k.name, zeit: jetzt(), ...(grund ? { grund: kurz(grund, 500) } : {}) } });
    sichern();
    if (MIT_PAKET.includes(e.art)) fs.rmSync(paketDatei(e.id), { force: true });
    return e;
  };
  const enthaeltAenderung = (e) => (e.art && e.art !== "meldung") || !!e.aenderung || !!e.vorschlag;
  const ablehnen = (id, { grund } = {}, k) => {
    const e = offen(id);
    return schliessen(e, enthaeltAenderung(e) ? "abgelehnt" : "erledigt", k, grund);
  };
  // „erledigt“ setzen oder wieder öffnen
  const erledigt = (id, ja, k) => {
    const e = finde(id);
    if (ja) return e.erledigt ? e : ablehnen(id, {}, k);
    if (!e.erledigt) return e;
    if (e.status === "frei") throw fehler(409, "Schon freigegeben. Mach die Änderung über den Verlauf rückgängig.");
    if (MIT_PAKET.includes(e.art)) throw fehler(409, "Die Datei ist nicht mehr da. Lade sie noch einmal hoch.");
    delete e.entschieden;
    Object.assign(e, { status: "offen", erledigt: false });
    sichern();
    return e;
  };

  // Einzelheiten eines Pakets: jede Aufgabe mit dem, was sich ändert
  const einzeln = (id) => {
    const e = finde(id);
    if (e.erledigt || !MIT_PAKET.includes(e.art)) return e;
    const p = paketLesen(e);
    if (e.art === "inhalt") return { ...e, inhalt: p.inhalt, bisher: (inhaltLesen(e.name) || {}).inhalt || null };
    return {
      ...e,
      aufgaben: [...p.aufgaben.map((a) => {
        const art = paketArt(a.id, a);
        const u = art === "neu" || art === "gleich" ? {} : unterschied(bank().aufgaben[a.id], a);
        return { id: a.id, art, konflikt: art !== "gleich" && paketKonflikt(p, a.id), ...(art === "neu" ? { neu: a } : { q: kurz(a.q, 300), ...u }) };
      }), ...SCHALTER.flatMap((art) => (p[art] || []).map((aid) => {
        const a = Object.hasOwn(bank().aufgaben, aid) ? bank().aufgaben[aid] : null;
        return { id: aid, art: a && schaltet(art, a) ? art : "gleich", konflikt: false, q: kurz(a && a.q, 300) };
      }))],
    };
  };

  // Admins sehen alles, alle anderen ihre eigenen Meldungen und was daraus wurde.
  const sichtbar = (k) => {
    if (k.rolle === "admin") return liste;
    return liste.filter((e) => (e.vonId ? e.vonId === k.id : e.von === k.name))
      .map((e) => ({ id: e.id, art: e.art || "meldung", aufgabe: e.aufgabe, q: e.q, text: e.text, von: e.von, zeit: e.zeit, erledigt: !!e.erledigt, status: e.status || (e.erledigt ? "erledigt" : "offen"), ...(e.entschieden ? { entschieden: { zeit: e.entschieden.zeit, grund: e.entschieden.grund } } : {}) }));
  };

  // ---- Sicherung ----
  const sichere = () => ({
    meldungen: liste,
    pool: Object.fromEntries(liste.filter((e) => !e.erledigt && MIT_PAKET.includes(e.art)).map((e) => [e.id, lies(paketDatei(e.id), null)]).filter(([, p]) => p)),
    verlauf: verlaufZeilen().map(parse).filter(Boolean),
  });
  const pruefe = (s) => {
    const pool = s.pool && typeof s.pool === "object" ? s.pool : {};
    const paketOk = (e) => {
      const p = Object.hasOwn(pool, e.id) ? pool[e.id] : null;
      if (!p || typeof p !== "object") return false;
      return e.art === "import" ? Array.isArray(p.aufgaben) && p.aufgaben.every((a) => a && typeof a.id === "string" && ID.test(a.id)) && !!p.basis && typeof p.basis === "object" && SCHALTER.every((art) => p[art] === undefined || (Array.isArray(p[art]) && p[art].every((x) => typeof x === "string")))
        : (istMoodle(e.name) || e.name === "nachschlagewerk") && !!p.inhalt && typeof p.inhalt === "object" && !Array.isArray(p.inhalt);
    };
    const meldungen = (Array.isArray(s.meldungen) ? s.meldungen : []).filter((m) => {
      if (!m || typeof m !== "object" || typeof m.id !== "string" || !ID.test(m.id)) return false;
      if (m.art !== undefined && !ARTEN.includes(m.art)) return false;
      if (MIT_PAKET.includes(m.art)) return m.erledigt || paketOk(m);
      return typeof (m.art === "lexikon" ? m.eintrag : m.aufgabe) === "string";
    });
    return {
      meldungen: kuerzen(meldungen),
      pool: Object.fromEntries(meldungen.filter((m) => !m.erledigt && MIT_PAKET.includes(m.art)).map((m) => [m.id, pool[m.id]])),
      verlauf: (Array.isArray(s.verlauf) ? s.verlauf : []).filter((z) => z && typeof z === "object" && typeof z.id === "string" && typeof z.ziel === "string"),
    };
  };
  const neueMeldungen = (neu) => {
    const schon = new Set(liste.map((m) => m.id));
    return neu.meldungen.filter((m) => !schon.has(m.id));
  };
  const zusammenfuehren = (neu, map) => {
    const dazu = neueMeldungen(neu).map((m) => {
      const { vonId, ...rest } = m;
      return map[vonId] ? { ...rest, vonId: map[vonId] } : rest;
    });
    for (const m of dazu) if (neu.pool[m.id]) atomar(paketDatei(m.id), JSON.stringify(neu.pool[m.id]));
    liste = kuerzen([...liste, ...dazu].sort((x, y) => String(x.zeit || "").localeCompare(String(y.zeit || ""))));
    sichern();
    const alt = verlaufZeilen().map(parse).filter(Boolean);
    const ids = new Set(alt.map((z) => z.id));
    const zeilen = neu.verlauf.filter((z) => !ids.has(z.id));
    if (zeilen.length) atomar(verlaufDatei, [...alt, ...zeilen].sort((x, y) => String(x.zeit).localeCompare(String(y.zeit))).map((z) => JSON.stringify(z) + "\n").join(""));
  };

  // ---- Auskunft und Löschen eines Kontos ----
  const istVon = (e, k) => (e.vonId ? e.vonId === k.id : e.von === k.name);
  const auskunft = (k) => ({
    meldungen: liste.filter((e) => istVon(e, k)).map(({ vonId, ...e }) => ({ ...e, ...(MIT_PAKET.includes(e.art) ? { inhalt: lies(paketDatei(e.id), null) } : {}) })),
    verlauf: verlaufZeilen().map(parse).filter((z) => z && [z.von, z.bearbeitet, z.freigabe].includes(k.name)),
  });
  // Einträge und Änderungen bleiben für die Pflege der Aufgaben, aber ohne den Namen
  const kontoEntfernen = (k, ersatz) => {
    for (const e of liste) {
      if (istVon(e, k)) Object.assign(e, { von: ersatz, vonId: "geloescht" });
      if (e.bearbeitet === k.name) e.bearbeitet = ersatz;
      if (e.entschieden && e.entschieden.von === k.name) e.entschieden.von = ersatz;
    }
    sichern();
    let anders = false;
    const zeilen = verlaufZeilen().map((t) => {
      const z = parse(t);
      const felder = z ? ["von", "bearbeitet", "freigabe"].filter((f) => z[f] === k.name) : [];
      if (!felder.length) return t;
      anders = true;
      for (const f of felder) z[f] = ersatz;
      return JSON.stringify(z);
    });
    if (anders) atomar(verlaufDatei, zeilen.map((z) => z + "\n").join(""));
  };

  return {
    aufgabeAendern, aufgabeNeu, aufgabeSichtbar, melden, importieren, lexikonAendern, inhaltAendern,
    freigeben, ablehnen, erledigt, einzeln, sichtbar, verlauf, verlaufGesamt,
    anzahlOffen: () => liste.filter((e) => !e.erledigt).length,
    sichere, pruefe, neueMeldungen, zusammenfuehren, auskunft, kontoEntfernen,
  };
};
