import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { starteServer } from "../src/server.js";
import { erstelleFreunde } from "../src/freunde/index.js";
import { LIVE } from "../src/freunde/live.js";
import { werten, ersteRunde, naechsteRunde, siegerVon } from "../src/freunde/regeln.js";
import { schnell, tagesFragen, leiterFragen, duellThemen, aussagen, bereichVon, spielbar, abzug, zieh, vieleFragen, gemeinsameFragen } from "../src/freunde/aufgaben.js";
import { wuerfeln, neuesBrett, beantworten, weitergeben, brettAnsicht } from "../src/freunde/brett.js";
import { erstelleMitteilungen } from "../src/mitteilungen/index.js";
import { pruefeZiel } from "../src/mitteilungen/kanaele/webpush.js";

const mc = (i, lf, mehr = {}) => ({ id: `m${lf}-${i}`, type: "mc", lf, topic: `Thema ${lf}`, q: `Frage ${lf} ${i}?`, a: `richtig ${i}`, options: [`richtig ${i}`, "falsch 1", "falsch 2", "falsch 3"], ...mehr });
const BANK = Object.fromEntries([
  ...["lf1", "lf2", "lf3", "lf4"].flatMap((lf) => Array.from({ length: 20 }, (_, i) => mc(i, lf, { niveau: 1 + (i % 3) }))),
  mc(1, "lf9"),
  { ...mc(99, "lf1"), id: "versteckt", verborgen: true },
  { ...mc(98, "lf1"), id: "freiwillig", zusatz: true },
  { ...mc(97, "lf1"), id: "lang", q: "x".repeat(201) },
  { ...mc(1, "lf11"), id: "z1", diagram: "zeichen" },
  { id: "r1", type: "card", lf: "lf1", topic: "Ohm", q: "I bei {{U}} V?", a: "{{I}} A", calc: true, ergebnis: { wert: "{{I}}", einheit: "A" }, variablen: { U: { werte: [10, 20] } }, berechnet: { I: { formel: "U / 10" } } },
].map((a) => [a.id, a]));

// Vier und mehr Konten ohne HTTP, mit gestellter Uhr
const aufbau = ({ darfBeruf, namen = ["Anna", "Ben", "Cem", "Dana", "Emil", "Fee", "Gil", "Hanna"], bank = BANK } = {}) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "freunde-"));
  let jetzt = new Date("2026-12-30T10:00:00Z"); // Mittwoch
  let konten = namen.map((name, i) => ({ id: "k" + (i + 1), name }));
  const lern = {};
  const gemeldet = [];
  let seed = 7;
  const zufall = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const neu = () => erstelleFreunde({ dir, konten: () => konten, lernstand: (id) => lern[id] || { settings: {}, lists: {} }, aufgaben: () => bank, beruf: (id) => (lern[id] && lern[id].settings.beruf) || "vt", ...(darfBeruf ? { darfBeruf } : {}), uhr: () => jetzt, zufall, takt: false, melde: (inhalt, id, werte) => gemeldet.push([inhalt, id, werte]) });
  let f = neu();
  const ruf = async (k, method, pfad, body) => {
    let r;
    const url = new URL("http://x/" + pfad);
    const da = await f.behandle({ method }, null, url, url.pathname.split("/").filter(Boolean).map(decodeURIComponent), konten.find((x) => x.id === k), { json: (_, s, b) => { r = b; }, lesen: async () => body });
    assert.ok(da, `${method} ${pfad} kennt der Server nicht`);
    return JSON.parse(JSON.stringify(r));
  };
  const freunde = async (a, b) => { await ruf(a, "POST", "freunde/anfragen", { konto: b }); await ruf(b, "POST", `freunde/anfragen/${a}`, { annehmen: true }); };
  return { dir, ruf, freunde, lern, gemeldet, vor: (h) => { jetzt = new Date(jetzt.getTime() + h * 3600_000); }, tick: () => f.aufraeumen(), f: () => f, neustart: () => { f = neu(); }, loesche: (id) => { konten = konten.filter((k) => k.id !== id); f.kontoEntfernen(id); } };
};
const status = (n) => (e) => { assert.equal(e.status, n, e.message); return true; };

test("Freunde: Suche nach Namen, Anfrage, Annehmen, Entfernen", async () => {
  const u = aufbau();
  await assert.rejects(u.ruf("k1", "GET", "freunde/suche?q=be"), status(400));
  assert.deepEqual(await u.ruf("k1", "GET", "freunde/suche?q=BEN"), [{ id: "k2", name: "Ben", status: "frei" }]);
  assert.equal((await u.ruf("k1", "POST", "freunde/anfragen", { konto: "k2" })).status, "angefragt");
  await u.ruf("k1", "POST", "freunde/anfragen", { konto: "k2" }); // doppelt schadet nicht
  assert.deepEqual(u.gemeldet, [["freund-anfrage", "k2", { gegner: "Anna" }]]);
  assert.equal((await u.ruf("k1", "GET", "freunde")).freunde.length, 0, "erst nach dem Annehmen");
  assert.equal(u.f().offen("k2"), 1);
  await assert.rejects(u.ruf("k3", "POST", "freunde/anfragen/k1", { annehmen: true }), status(404)); // fremde Anfrage
  const b = await u.ruf("k2", "POST", "freunde/anfragen/k1", { annehmen: true });
  assert.deepEqual(b.freunde.map((x) => x.name), ["Anna"]);
  u.neustart();
  assert.deepEqual((await u.ruf("k1", "GET", "freunde")).freunde.map((x) => x.name), ["Ben"]);
  // Beide fragen einander: gleich befreundet
  await u.ruf("k1", "POST", "freunde/anfragen", { konto: "k3" });
  assert.equal((await u.ruf("k3", "POST", "freunde/anfragen", { konto: "k1" })).status, "freund");
  // Nicht auffindbar
  await u.ruf("k4", "PUT", "freunde/einstellungen", { suchbar: false, global: "ja" });
  assert.deepEqual(await u.ruf("k1", "GET", "freunde/suche?q=dana"), []);
  await assert.rejects(u.ruf("k1", "POST", "freunde/anfragen", { konto: "k4" }), status(404));
  assert.equal((await u.ruf("k4", "GET", "freunde")).einstellungen.global, false, "nur echte Schalterwerte");
  assert.deepEqual((await u.ruf("k1", "DELETE", "freunde/k2")).freunde.map((x) => x.name), ["Cem"]);
  assert.equal((await u.ruf("k2", "GET", "freunde")).freunde.length, 0);
});

test("Scoreboard: Freunde immer, global nur mit Zustimmung, Woche ab Montag, ohne Truhen-XP", async () => {
  const u = aufbau();
  await u.freunde("k1", "k2");
  u.lern.k1 = { settings: { gamification: { xp: 9999, streak: 4, lastStreakDate: "2026-12-30", xpTage: { "2026-12-27": 500, "2026-12-28": 40, "2026-12-30": 60 } } }, lists: {} };
  u.lern.k2 = { settings: { gamification: { xp: 1, streak: 2, lastStreakDate: "2026-12-29", xpTage: { "2026-12-29": 130 } } }, lists: {} };
  const f = await u.ruf("k1", "GET", "freunde/scoreboard");
  assert.equal(f.ab, "2026-12-28");
  assert.deepEqual(f.liste.map((x) => [x.name, x.woche, x.serie, x.ich]), [["Ben", 130, 2, false], ["Anna", 100, 4, true]]);
  assert.deepEqual((await u.ruf("k1", "GET", "freunde/scoreboard?art=global")).liste, []);
  await u.ruf("k3", "PUT", "freunde/einstellungen", { global: true });
  const g = await u.ruf("k1", "GET", "freunde/scoreboard?art=global");
  assert.equal(g.dabei, false);
  assert.deepEqual(g.liste.map((x) => x.name), ["Cem"]);
  assert.ok(!JSON.stringify(g).includes("k3"), "keine Konto-Nummern");
  await u.ruf("k3", "PUT", "freunde/einstellungen", { global: false });
  assert.deepEqual((await u.ruf("k1", "GET", "freunde/scoreboard?art=global")).liste, []);
});

test("Profil: Bild und Lerntage nur für Freunde, Bild auch im Scoreboard", async () => {
  const u = aufbau();
  u.lern.k2 = {
    settings: { avatar: { fell: "mint", kopf: "helm", gesicht: '"><script>', boese: "x", koerper: 3 }, gamification: { xp: 340, xpTage: { "2026-12-30": 60 }, streak: 2, lastStreakDate: "2026-12-30" }, examDay: "2027-05-01" },
    lists: { days: { "2026-12-30": { n: 12, richtig: 3 }, "2026-12-29": { n: 0 }, "2026-01-01": { n: 9 }, kaputt: { n: 4 } } },
  };
  await assert.rejects(u.ruf("k1", "GET", "freunde/k2"), status(404));
  await u.ruf("k1", "POST", "freunde/anfragen", { konto: "k2" });
  await assert.rejects(u.ruf("k1", "GET", "freunde/k2"), status(404), "eine offene Anfrage reicht nicht");
  await u.ruf("k2", "POST", "freunde/anfragen/k1", { annehmen: true });
  assert.deepEqual(await u.ruf("k1", "GET", "freunde/k2"), { id: "k2", name: "Ben", beruf: "vt", woche: 60, serie: 2, ziel: true, siege: 0, turniere: 0, avatar: { fell: "mint", kopf: "helm" }, xp: 340, tage: { "2026-12-30": { n: 12 } } });
  assert.equal((await u.ruf("k1", "GET", "freunde/k1")).name, "Anna", "das eigene geht immer");
  assert.deepEqual((await u.ruf("k1", "GET", "freunde/scoreboard")).liste.map((x) => [x.id, x.avatar]), [["k2", { fell: "mint", kopf: "helm" }], ["k1", undefined]]);
  await u.ruf("k2", "PUT", "freunde/einstellungen", { global: true });
  const g = (await u.ruf("k3", "GET", "freunde/scoreboard?art=global")).liste;
  assert.deepEqual([g[0].avatar.kopf, "id" in g[0]], ["helm", false]);
  await u.ruf("k1", "DELETE", "freunde/k2");
  await assert.rejects(u.ruf("k1", "GET", "freunde/k2"), status(404));
});

test("Aufgaben: nur kurze, sichtbare Auswahlfragen aus der Bank", () => {
  assert.ok(schnell(BANK["mlf1-1"]));
  for (const id of ["versteckt", "freiwillig", "lang", "r1"]) assert.ok(!schnell(BANK[id]), id);
  assert.ok(!duellThemen(BANK, { n: 99 }).includes("lf9"), "zu wenige Fragen");
  const t = tagesFragen(BANK);
  assert.equal(t.length, 5);
  assert.equal(new Set(t.map((x) => x.id)).size, 5);
  assert.ok(t.some((x) => x.id === "z1") && t.some((x) => x.id === "r1" && x.rechnen && Number.isInteger(x.seed)));
  const l = leiterFragen(BANK);
  assert.equal(l.length, 12);
  const n = l.map((x) => BANK[x.id].niveau || 2);
  assert.deepEqual(n, [...n].sort());
  for (const a of aussagen(BANK, 40)) assert.equal(a.stimmt, a.gezeigt === a.a);
  assert.deepEqual(tagesFragen({}), []);
});

test("Wertung der Spiele", () => {
  const fragen = Array.from({ length: 12 }, (_, i) => ({ id: "f" + i, a: "r", stimmt: true }));
  const r = (n, dann = []) => [...Array(n).fill("r"), ...dann];
  assert.equal(werten({ art: "rennen", fragen }, { antworten: r(5, ["x", "r"]), sek: 10 }).punkte, 5);
  assert.equal(werten({ art: "leiter", fragen }, { antworten: r(6, ["x"]), sek: 10 }).punkte, 4, "fällt auf die sichere Sprosse");
  assert.equal(werten({ art: "leiter", fragen }, { antworten: r(6), sek: 10 }).punkte, 6, "aufgehört");
  assert.equal(werten({ art: "leiter", fragen }, { antworten: r(3, [null]), sek: 10 }).punkte, 0);
  assert.equal(werten({ art: "leiter", fragen }, { antworten: r(12), sek: 10 }).punkte, 12);
  const s = werten({ art: "stimmt", fragen }, { antworten: [true, true, true, false] });
  assert.deepEqual([s.punkte, s.richtig, s.falsch], [2, 3, 1]);
  assert.equal(werten({ art: "fachwort" }, { geschafft: true, versuche: 2 }).punkte, 5);
  assert.equal(werten({ art: "rennen", fragen }, {}), null);
  assert.deepEqual(siegerVon({ a: { punkte: 3, sek: 9 }, b: { punkte: 3, sek: 5 } }), ["b"]);
  for (const n of [2, 3, 4, 5, 6, 7, 8]) {
    let runde = ersteRunde(Array.from({ length: n }, (_, i) => "p" + i));
    assert.equal(runde.flatMap((m) => [m.a, m.b]).filter(Boolean).length, n);
    let z = 0;
    while (runde.length > 1) { runde = naechsteRunde(runde.map((m) => (m.fertig ? m : { ...m, sieger: m.a, fertig: true }))); z++; }
    assert.equal(z + 1, Math.ceil(Math.log2(n)));
  }
});

const spielen = async (u, k, id, richtig, sek = 5) => {
  const st = await u.ruf(k, "POST", `spiele/${id}/start`);
  return u.ruf(k, "POST", `spiele/${id}/antworten`, { antworten: st.fragen.map((f, i) => (i < richtig ? f.a : "falsch")), sek: st.spiel.art === "blitzduell" ? st.fragen.map(() => sek) : sek });
};

test("Blitzduell: abwechselnd Thema wählen, gleiche Fragen, kein Vorgriff auf die Antworten", async () => {
  const u = aufbau();
  await assert.rejects(u.ruf("k1", "POST", "spiele", { art: "blitzduell", gegner: ["k2"] }), status(403));
  await u.freunde("k1", "k2"); await u.freunde("k1", "k3");
  await assert.rejects(u.ruf("k1", "POST", "spiele", { art: "blitzduell", gegner: ["k2", "k3"] }), status(400));
  await assert.rejects(u.ruf("k1", "POST", "spiele", { art: "ko", gegner: ["k2"] }), status(400));
  const s = await u.ruf("k1", "POST", "spiele", { art: "blitzduell", gegner: ["k2"] });
  assert.equal(s.tun, "thema");
  assert.equal(s.themen.length, 3);
  await assert.rejects(u.ruf("k2", "POST", `spiele/${s.id}/thema`, { lf: s.themen[0] }), status(409));
  await assert.rejects(u.ruf("k3", "GET", `spiele/${s.id}`), status(404));
  await assert.rejects(u.ruf("k1", "POST", `spiele/${s.id}/thema`, { lf: "lf9" }), status(400));
  const start = await u.ruf("k1", "POST", `spiele/${s.id}/thema`, { lf: s.themen[0] });
  assert.equal(start.fragen.length, 3);
  await spielen(u, "k1", s.id, 3);
  await assert.rejects(u.ruf("k1", "POST", `spiele/${s.id}/antworten`, { antworten: [] }), status(409));
  assert.deepEqual(u.gemeldet.at(-1), ["spiel-dran", "k2", { gegner: "Anna", spielname: "Blitzduell" }]);
  const sicht = await u.ruf("k2", "GET", `spiele/${s.id}`);
  assert.deepEqual(sicht.runden[0].gegner, [], "Ergebnis der anderen erst nach der eigenen Runde");
  assert.equal(sicht.spieler.find((p) => !p.ich).ergebnis.punkte, 0);
  assert.deepEqual((await u.ruf("k2", "POST", `spiele/${s.id}/start`)).fragen, start.fragen);
  let z = await spielen(u, "k2", s.id, 1);
  for (const [a, b] of [["k2", "k1"], ["k1", "k2"]]) {
    z = await u.ruf(a, "GET", `spiele/${s.id}`);
    await u.ruf(a, "POST", `spiele/${s.id}/thema`, { lf: z.themen[0] });
    await spielen(u, a, s.id, 2); z = await spielen(u, b, s.id, 2);
  }
  assert.equal(z.stand, "fertig");
  assert.equal(z.spieler.find((p) => p.name === "Anna").sieger, true);
  assert.deepEqual(z.spieler.map((p) => p.ergebnis.punkte), [7, 5]);
  assert.equal((await u.ruf("k1", "GET", "freunde")).ich.siege, 1);
  // Frist: Wer nicht weiterspielt, verliert. Hat noch niemand gespielt, zählt es nicht.
  const d = await u.ruf("k1", "POST", "spiele", { art: "blitzduell", gegner: ["k2"] });
  const e = await u.ruf("k1", "POST", "spiele", { art: "blitzduell", gegner: ["k3"] });
  await u.ruf("k1", "POST", `spiele/${d.id}/thema`, { lf: d.themen[0] });
  await spielen(u, "k1", d.id, 0);
  u.vor(73);
  assert.equal((await u.ruf("k1", "GET", `spiele/${d.id}`)).spieler[0].sieger, true);
  assert.equal((await u.ruf("k1", "GET", `spiele/${e.id}`)).stand, "abgelaufen");
});

test("Spiele für mehrere: alle bekommen dieselben Fragen, Ergebnisse erst nach dem eigenen Versuch", async () => {
  const u = aufbau();
  for (const k of ["k2", "k3", "k4"]) await u.freunde("k1", k);
  for (const art of ["rennen", "stimmt", "leiter", "fachwort"]) {
    const s = await u.ruf("k1", "POST", "spiele", { art, gegner: ["k2", "k3", "k4"] });
    const a = await u.ruf("k1", "POST", `spiele/${s.id}/start`);
    const b = await u.ruf("k2", "POST", `spiele/${s.id}/start`);
    assert.deepEqual(a.fragen, b.fragen);
    assert.equal(a.wort, b.wort);
    const gut = art === "fachwort" ? { geschafft: true, versuche: 2, sek: 3 } : art === "stimmt" ? { antworten: a.fragen.map((f) => f.stimmt) } : { antworten: a.fragen.map((f) => f.a), sek: 4 };
    const mies = art === "fachwort" ? { geschafft: false, versuche: 6, sek: 3 } : art === "stimmt" ? { antworten: a.fragen.map((f) => !f.stimmt) } : { antworten: ["falsch"], sek: 4 };
    await u.ruf("k1", "POST", `spiele/${s.id}/antworten`, mies);
    assert.equal((await u.ruf("k2", "GET", `spiele/${s.id}`)).spieler[0].ergebnis, undefined);
    await assert.rejects(u.ruf("k1", "POST", `spiele/${s.id}/antworten`, gut), status(409));
    await u.ruf("k2", "POST", `spiele/${s.id}/antworten`, gut);
    await u.ruf("k3", "POST", `spiele/${s.id}/ablehnen`);
    assert.equal((await u.ruf("k1", "GET", `spiele/${s.id}`)).stand, "laeuft");
    u.vor(73);
    const z = await u.ruf("k1", "GET", `spiele/${s.id}`);
    assert.equal(z.stand, "fertig", art);
    assert.deepEqual(z.spieler.filter((p) => p.sieger).map((p) => p.name), ["Ben"], art);
    assert.ok(!(await u.ruf("k3", "GET", "spiele")).spiele.some((x) => x.id === s.id));
  }
  u.vor(24 * 15); u.tick();
  assert.equal((await u.ruf("k1", "GET", "spiele")).spiele.length, 0, "alte Spiele räumt der Server weg");
});

test("Wortwabe: gleicher Schlüssel für alle, mehr Punkte gewinnen, Unsinn zählt nicht", async () => {
  const u = aufbau();
  await u.freunde("k1", "k2");
  assert.equal((await u.ruf("k1", "GET", "freunde")).waben, true);
  const s = await u.ruf("k1", "POST", "spiele", { art: "waben", gegner: ["k2"] });
  const a = await u.ruf("k1", "POST", `spiele/${s.id}/start`);
  const b = await u.ruf("k2", "POST", `spiele/${s.id}/start`);
  assert.equal(a.wort, b.wort);
  assert.equal(a.sek, 180);
  for (const x of [{}, { punkte: "9", woerter: 1 }, { punkte: -1, woerter: 1 }]) await assert.rejects(u.ruf("k1", "POST", `spiele/${s.id}/antworten`, x), status(400));
  await u.ruf("k1", "POST", `spiele/${s.id}/antworten`, { punkte: 31, woerter: 6 });
  assert.equal((await u.ruf("k2", "GET", `spiele/${s.id}`)).spieler[0].ergebnis, undefined);
  const z = await u.ruf("k2", "POST", `spiele/${s.id}/antworten`, { punkte: 12, woerter: 8 });
  assert.equal(z.stand, "fertig");
  assert.deepEqual(z.spieler.map((p) => [p.ergebnis.punkte, p.ergebnis.richtig, p.sieger]), [[31, 6, true], [12, 8, false]]);
});

test("K.-o.-Runde: zu zweit ein Duell, sonst Turnier mit Freilos, Fristen und Sieger", async () => {
  const u = aufbau();
  for (const k of ["k2", "k3", "k4", "k5"]) await u.freunde("k1", k);
  const zwei = await u.ruf("k1", "POST", "turniere", { gegner: ["k2"] });
  await assert.rejects(u.ruf("k1", "POST", `turniere/${zwei.id}/starten`), status(409));
  const los = await u.ruf("k2", "POST", `turniere/${zwei.id}/annehmen`);
  assert.equal(los.stand, "laeuft");
  assert.equal(los.baum.length, 1);
  const id = los.baum[0][0].spiel;
  assert.equal((await u.ruf("k2", "POST", `spiele/${id}/start`)).fragen.length, 9);
  await spielen(u, "k2", id, 9);
  await spielen(u, "k1", id, 9, 3); // gleich viele Punkte, aber schneller
  const t2 = (await u.ruf("k1", "GET", "spiele")).turniere[0];
  assert.equal(t2.sieger, "Anna");
  assert.equal(t2.gewonnen, true);
  assert.equal((await u.ruf("k1", "GET", "freunde")).ich.turniere, 1);

  // Zu fünft: k5 sagt ab, k4 antwortet nicht. Nach 24 Stunden geht es mit den Zusagen los.
  const t = await u.ruf("k1", "POST", "turniere", { gegner: ["k2", "k3", "k4", "k5"] });
  await u.ruf("k2", "POST", `turniere/${t.id}/annehmen`);
  await u.ruf("k3", "POST", `turniere/${t.id}/annehmen`);
  await u.ruf("k5", "POST", `turniere/${t.id}/ablehnen`);
  assert.equal(u.f().offen("k4"), 1);
  u.vor(25); u.tick();
  const lies = async (k) => (await u.ruf(k, "GET", "spiele")).turniere.find((x) => x.id === t.id);
  let a = await lies("k1");
  assert.equal(a.baum[0].length, 2);
  assert.equal(a.baum[0].filter((m) => m.fertig).length, 1, "ein Freilos");
  // Im Duell spielt nur eine Person: die andere scheidet mit Ablauf der Frist aus
  const offen = [];
  for (const k of ["k1", "k2", "k3"]) for (const m of (await lies(k)).baum[0]) if (m.spiel) offen.push([k, m.spiel]);
  assert.equal(offen.length, 2);
  await spielen(u, ...offen[0], 2);
  u.vor(25); u.tick();
  a = await lies("k1");
  assert.equal(a.baum.length, 2);
  // Im Finale spielt niemand: kein Sieger, und nichts bleibt hängen
  u.vor(25); u.tick();
  a = await lies("k1");
  assert.equal(a.stand, "fertig");
  assert.equal(a.sieger, null);
});

test("Tages-Challenge und Wort des Tages: für alle gleich, ein Versuch, am nächsten Tag neu", async () => {
  const u = aufbau();
  await u.freunde("k1", "k2");
  const a = await u.ruf("k1", "GET", "challenge");
  const b = await u.ruf("k3", "GET", "challenge");
  assert.equal(a.tag, "2026-12-30");
  assert.deepEqual(a.fragen, b.fragen);
  const alle = a.fragen.map((f) => (f.rechnen ? true : f.a));
  const nach = await u.ruf("k1", "POST", "challenge", { tag: a.tag, antworten: alle, sek: 50 });
  assert.equal(nach.ich.punkte, 5);
  await assert.rejects(u.ruf("k1", "POST", "challenge", { antworten: alle }), status(409));
  const vorher = await u.ruf("k2", "GET", "challenge");
  assert.equal(vorher.freundeFertig, 1);
  assert.deepEqual(vorher.liste, [], "Ergebnisse der Freunde erst nach dem eigenen Versuch");
  const k2 = await u.ruf("k2", "POST", "challenge", { antworten: ["falsch"], sek: 5 });
  assert.deepEqual(k2.liste.map((x) => [x.name, x.punkte]), [["Anna", 5], ["Ben", 0]]);
  assert.equal((await u.ruf("k3", "POST", "challenge", { antworten: alle })).liste.length, 1, "nur Freunde stehen in der Liste");
  assert.equal((await u.ruf("k1", "POST", "challenge/wort", { geschafft: true, versuche: 3, sek: 20 })).wort.ich.punkte, 4);
  await assert.rejects(u.ruf("k1", "POST", "challenge/wort", { geschafft: true, versuche: 1 }), status(409));
  u.vor(24);
  await assert.rejects(u.ruf("k1", "POST", "challenge", { tag: a.tag, antworten: alle }), status(409));
  const morgen = await u.ruf("k1", "GET", "challenge");
  assert.equal(morgen.ich, undefined);
  const schon = new Set(a.fragen.filter((f) => BANK[f.id].type === "mc" && f.id !== "z1").map((f) => f.id));
  assert.ok(!morgen.fragen.some((f) => schon.has(f.id)), "nicht gleich wieder dieselben");
});

// Zwei Berufe: Anna und Dana lernen Veranstaltungstechnik, Ben und Cem Bild und Ton
const THEMEN = { lf8: "Mikrofone und Funk", lf5: "Lichtgestaltung", lf6: "Netzwerk", but2: "Mikrofone und Mischpulte", but6: "Lichtrichtungen und Filter", but4: "Netzwerkkonfiguration" };
const zweiBerufe = async (opt = {}) => {
  const mehr = Object.entries(THEMEN).flatMap(([lf, topic]) => Array.from({ length: 12 }, (_, i) => mc(i, lf, { topic, niveau: 1 + (i % 3) })));
  const nurVt = [mc(1, "wiso"), mc(1, "lf2", { id: "netz", topic: "Schutzmaßnahmen", q: "Wofür steht das T in TN-S?" })];
  const bank = { ...BANK, ...Object.fromEntries([...mehr, ...nurVt, ...Array.from({ length: 12 }, (_, i) => mc(i, "butwiso"))].map((a) => [a.id, a])) };
  const u = aufbau({ bank, ...opt });
  for (const id of ["k2", "k3"]) u.lern[id] = { settings: { beruf: "but" }, lists: {} };
  for (const [a, b] of [["k1", "k2"], ["k2", "k3"], ["k1", "k3"], ["k1", "k4"]]) await u.freunde(a, b);
  return { ...u, bank };
};
const nurBut = (l) => l.length > 0 && l.every((f) => f.lf.startsWith("but"));

test("Berufe: im selben Beruf nur dessen Aufgaben, Tages-Challenge je Beruf", async () => {
  const u = await zweiBerufe();
  const f = await u.ruf("k1", "GET", "freunde");
  assert.equal(f.gemischt, true);
  assert.deepEqual(f.freunde.map((x) => [x.name, x.beruf]), [["Ben", "but"], ["Cem", "but"], ["Dana", "vt"]]);
  for (const art of ["rennen", "stimmt", "leiter"]) {
    const s = await u.ruf("k2", "POST", "spiele", { art, gegner: ["k3"] });
    assert.equal(s.gemischt, undefined);
    assert.ok(nurBut((await u.ruf("k3", "POST", `spiele/${s.id}/start`)).fragen), art);
  }
  const d = await u.ruf("k2", "POST", "spiele", { art: "blitzduell", gegner: ["k3"] });
  assert.ok(d.themen.every((lf) => lf.startsWith("but")));
  // Ein laufendes Spiel bleibt beim Beruf, auch wenn jemand wechselt
  u.lern.k2.settings.beruf = "vt";
  assert.ok(nurBut((await u.ruf("k2", "POST", `spiele/${d.id}/thema`, { lf: d.themen[0] })).fragen));
  u.lern.k2.settings.beruf = "but";
  const vt = await u.ruf("k1", "GET", "challenge"), bt = await u.ruf("k2", "GET", "challenge");
  assert.ok(vt.fragen.every((x) => !x.lf.startsWith("but")) && nurBut(bt.fragen));
  await u.ruf("k2", "POST", "challenge", { antworten: bt.fragen.map((x) => x.a), sek: 9 });
  await u.ruf("k2", "POST", "challenge/wort", { geschafft: true, versuche: 2 });
  assert.equal((await u.ruf("k1", "GET", "challenge")).freundeFertig, 0);
  assert.equal((await u.ruf("k3", "GET", "challenge")).freundeFertig, 1);
  u.neustart();
  assert.equal((await u.ruf("k2", "GET", "challenge")).ich.punkte, 5);
  u.loesche("k2");
  assert.equal((await u.ruf("k3", "GET", "challenge")).teilnehmer, 0);
});

test("Zwischen Berufen: gleiche Fragen nur aus gemeinsamer Technik, aus jedem Beruf etwa gleich viele", async () => {
  const u = await zweiBerufe();
  const gemeinsam = (l) => {
    assert.ok(l.length > 0 && l.every((x) => ["Ton", "Licht", "Netzwerk"].includes(x.lf) && THEMEN[u.bank[x.id].lf] === x.topic), JSON.stringify(l.map((x) => x.id)));
    const but = l.filter((x) => u.bank[x.id].lf.startsWith("but")).length;
    assert.ok(Math.abs(but - (l.length - but)) <= 3, `${but} von ${l.length} aus Bild und Ton`);
  };
  // Blitzduell: Bereiche statt Lernfelder, beide bekommen dasselbe
  const d = await u.ruf("k1", "POST", "spiele", { art: "blitzduell", gegner: ["k2"] });
  assert.equal(d.gemischt, true);
  assert.deepEqual([...d.themen].sort(), ["Licht", "Netzwerk", "Ton"]);
  const r1 = await u.ruf("k1", "POST", `spiele/${d.id}/thema`, { lf: "Ton" });
  assert.equal(r1.fragen.length, 3);
  gemeinsam(r1.fragen);
  await spielen(u, "k1", d.id, 3);
  u.lern.k2.settings.beruf = "vt"; // Wechsel mitten im Spiel
  assert.deepEqual((await u.ruf("k2", "POST", `spiele/${d.id}/start`)).fragen, r1.fragen);
  let z = await spielen(u, "k2", d.id, 1);
  u.lern.k2.settings.beruf = "but";
  assert.notEqual(z.themen[0], "Ton");
  for (const [a, b] of [["k2", "k1"], ["k1", "k2"]]) {
    z = await u.ruf(a, "GET", `spiele/${d.id}`);
    await u.ruf(a, "POST", `spiele/${d.id}/thema`, { lf: z.themen[0] });
    await spielen(u, a, d.id, 2); z = await spielen(u, b, d.id, 2);
  }
  assert.deepEqual([z.stand, z.spieler[0].sieger], ["fertig", true]);
  // K.-o.-Runde: Jede Paarung richtet sich nach den beiden. Es zählt der Beruf bei der Zusage.
  const t = await u.ruf("k1", "POST", "turniere", { gegner: ["k2"] });
  const los = await u.ruf("k2", "POST", `turniere/${t.id}/annehmen`, {});
  const ko = await u.ruf("k2", "POST", `spiele/${los.baum[0][0].spiel}/start`);
  assert.equal(ko.fragen.length, 9);
  gemeinsam(ko.fragen);
  const gleich = await u.ruf("k2", "POST", "turniere", { gegner: ["k3"] });
  const g = await u.ruf("k3", "POST", `turniere/${gleich.id}/annehmen`, {});
  assert.ok(nurBut((await u.ruf("k3", "POST", `spiele/${g.baum[0][0].spiel}/start`)).fragen));
  // Live-Quiz: Fragen stehen erst beim Start fest
  const q = await u.ruf("k1", "POST", "live", {});
  assert.equal(q.gemischt, undefined);
  assert.equal((await u.ruf("k2", "POST", `live/${q.code}/beitreten`)).gemischt, true);
  const gesehen = [];
  let s = await u.ruf("k1", "POST", `live/${q.code}/starten`);
  while (s.phase !== "ende") {
    if (s.phase === "frage") gesehen.push(s.frage);
    u.vor((LIVE.bereit + LIVE.sek) / 3600); await u.ruf("k1", "GET", `live/${q.code}`);
    u.vor(LIVE.loesung / 3600); s = await u.ruf("k1", "GET", `live/${q.code}`);
  }
  assert.equal(gesehen.length, 10);
  gemeinsam(gesehen);
  // Gemeinsamer Bereich geht für alle, ein Lernfeld aus einem anderen Beruf erst nach einer Warnung
  const ton = await u.ruf("k2", "POST", "live", { lf: "Ton" });
  await u.ruf("k1", "POST", `live/${ton.code}/beitreten`);
  assert.equal((await u.ruf("k2", "POST", `live/${ton.code}/starten`)).frage.lf, "Ton");
  // Im Warteraum steht, wie viele Fragen es mit den Berufen darin werden
  const voll = (await u.ruf("k1", "GET", "live")).fragen.Ton;
  const wr = await u.ruf("k1", "POST", "live", { lf: "Ton", anzahl: 50 });
  assert.ok(wr.von < voll);
  assert.equal((await u.ruf("k2", "POST", `live/${wr.code}/beitreten`)).von, voll);
  await u.ruf("k2", "POST", `live/${wr.code}/verlassen`);
  assert.equal((await u.ruf("k1", "GET", `live/${wr.code}`)).von, wr.von);
  const lf = await u.ruf("k1", "POST", "live", { lf: "lf1" });
  await assert.rejects(u.ruf("k2", "POST", `live/${lf.code}/beitreten`), (e) => e.status === 409 && e.grund === "beruf:lf1");
  const fremd = await u.ruf("k2", "POST", `live/${lf.code}/beitreten`, { trotzdem: true });
  assert.deepEqual([fremd.spieler.length, fremd.gemischt], [2, undefined], "es bleibt beim Lernfeld");
  assert.equal((await u.ruf("k4", "POST", `live/${lf.code}/beitreten`)).spieler.length, 3);
  assert.equal((await u.ruf("k1", "POST", `live/${lf.code}/starten`)).frage.lf, "lf1");
  // Auch selbst erstellen geht mit fremdem Lernfeld
  assert.equal((await u.ruf("k2", "POST", "live", { lf: "lf1" })).lf, "lf1");
  // Netzsysteme lernt nur die Veranstaltungstechnik, WiSo zählt nicht als Technik
  assert.equal(bereichVon(u.bank.netz), undefined);
  assert.equal(bereichVon(u.bank["mwiso-1"]), undefined);
});

test("Zwischen Berufen: eigene Fragen, an jeder Stelle gleich schwer, gewertet wird die eigene Liste", async () => {
  const u = await zweiBerufe();
  for (const art of ["rennen", "stimmt", "leiter"]) {
    const s = await u.ruf("k1", "POST", "spiele", { art, gegner: ["k2", "k4"] });
    const [a, b, c] = [await u.ruf("k1", "POST", `spiele/${s.id}/start`), await u.ruf("k2", "POST", `spiele/${s.id}/start`), await u.ruf("k4", "POST", `spiele/${s.id}/start`)];
    assert.ok(a.fragen.every((x) => !x.lf.startsWith("but")) && nurBut(b.fragen), art);
    assert.deepEqual(a.fragen, c.fragen, "gleicher Beruf, gleiche Fragen");
    assert.ok(a.fragen.length >= 12);
    const stufen = (x) => x.fragen.map((y) => u.bank[y.id].niveau || 2);
    assert.deepEqual(stufen(a), stufen(b), art);
    const richtig = (x) => ({ antworten: x.fragen.map((y) => (art === "stimmt" ? y.stimmt : y.a)), sek: 9 });
    await u.ruf("k1", "POST", `spiele/${s.id}/antworten`, art === "stimmt" ? { antworten: a.fragen.map((y) => !y.stimmt) } : { antworten: ["falsch"], sek: 5 });
    await u.ruf("k4", "POST", `spiele/${s.id}/ablehnen`);
    const e = await u.ruf("k2", "POST", `spiele/${s.id}/antworten`, richtig(b));
    assert.equal(e.spieler.find((p) => p.ich).ergebnis.richtig, b.fragen.length, art);
    assert.deepEqual([e.stand, e.spieler.find((p) => p.ich).sieger], ["fertig", true]);
  }
  const w = await u.ruf("k1", "POST", "spiele", { art: "fachwort", gegner: ["k2"] });
  assert.equal((await u.ruf("k2", "POST", `spiele/${w.id}/start`)).spiel.gemischt, true);
  // Fehlen einem Beruf die Aufgaben, entsteht kein halbes Spiel
  const leer = aufbau();
  leer.lern.k2 = { settings: { beruf: "but" }, lists: {} };
  await leer.freunde("k1", "k2");
  for (const art of ["rennen", "stimmt", "leiter", "blitzduell"]) await assert.rejects(leer.ruf("k1", "POST", "spiele", { art, gegner: ["k2"] }), status(409), art);
  await assert.rejects(leer.ruf("k1", "POST", "turniere", { gegner: ["k2"] }), status(409));
  assert.equal((await leer.ruf("k1", "GET", "spiele")).spiele.length, 0);
});

test("Live-Quiz: mit Code, gleiche Zeit, Lösung erst danach, schnelle Antworten zählen mehr", async () => {
  const u = aufbau();
  const q = await u.ruf("k1", "POST", "live", {});
  assert.match(q.code, /^\d{5}$/);
  await assert.rejects(u.ruf("k1", "POST", `live/${q.code}/starten`), status(409));
  await assert.rejects(u.ruf("k2", "POST", "live/00000/beitreten"), status(404));
  await u.ruf("k2", "POST", `live/${q.code}/beitreten`); // auch ohne Freundschaft
  await assert.rejects(u.ruf("k3", "GET", `live/${q.code}`), status(403));
  await assert.rejects(u.ruf("k2", "POST", `live/${q.code}/starten`), status(403));
  let s = await u.ruf("k1", "POST", `live/${q.code}/starten`);
  assert.equal(s.phase, "frage");
  assert.equal(s.frage.a, undefined, "keine Lösung vor dem Ende der Frage");
  await assert.rejects(u.ruf("k3", "POST", `live/${q.code}/beitreten`), status(409));
  const loesung = (id) => BANK[id].a;
  const sek = (n) => u.vor(n / 3600);
  sek(LIVE.bereit + 1);
  await u.ruf("k2", "GET", `live/${q.code}`);
  s = await u.ruf("k1", "POST", `live/${q.code}/antwort`, { nr: 0, antwort: loesung(s.frage.id) });
  assert.equal(s.phase, "frage");
  assert.ok(s.spieler.every((p) => p.punkte === 0), "Punktestand verrät die Antwort nicht");
  sek(5);
  s = await u.ruf("k2", "POST", `live/${q.code}/antwort`, { nr: 0, antwort: loesung(s.frage.id) });
  assert.equal(s.phase, "loesung");
  assert.ok(s.spieler[0].name === "Anna" && s.spieler[0].punkte > s.spieler[1].punkte && s.spieler[1].punkte >= 500);
  assert.equal(s.frage.a, loesung(s.frage.id));
  // Danach antwortet niemand mehr: Das Quiz läuft von selbst bis zum Ende
  sek(600);
  s = await u.ruf("k1", "GET", `live/${q.code}`);
  assert.equal(s.phase, "ende");
  assert.equal((await u.ruf("k1", "GET", "freunde")).ich.siege, 1);
  await u.ruf("k1", "GET", `live/${q.code}`);
  assert.equal((await u.ruf("k1", "GET", "freunde")).ich.siege, 1, "nur einmal gezählt");
});

test("Live-Quiz: Anzahl der Fragen ist einstellbar, so weit der Bestand reicht", async () => {
  const u = aufbau();
  const info = await u.ruf("k1", "GET", "live");
  assert.deepEqual(info.anzahl, { min: 5, max: 50, vorgabe: 10 });
  assert.deepEqual([info.fragen[""], info.fragen.lf1, info.fragen.lf9], [82, 20, 1]);
  const von = async (b) => (await u.ruf("k1", "POST", "live", b)).von;
  assert.equal(await von({}), 10, "ältere App");
  assert.equal(await von({ anzahl: 30 }), 30);
  assert.equal(await von({ anzahl: 999 }), 50);
  assert.equal(await von({ anzahl: 1 }), 5);
  assert.equal(await von({ anzahl: "30" }), 10);
  assert.equal(await von({ anzahl: 50, lf: "lf1" }), 20, "mehr gibt es dort nicht");
  // 50 Fragen laufen ohne Doppelte bis zum Ende, auch wenn lange niemand nachfragt
  const q = await u.ruf("k1", "POST", "live", { anzahl: 50 });
  await u.ruf("k2", "POST", `live/${q.code}/beitreten`);
  let s = await u.ruf("k1", "POST", `live/${q.code}/starten`);
  const ids = new Set();
  for (let i = 0; i < 50; i++) {
    assert.deepEqual([s.phase, s.nr], ["frage", i]);
    ids.add(s.frage.id);
    u.vor((LIVE.bereit + LIVE.sek + LIVE.loesung) / 3600); s = await u.ruf("k1", "GET", `live/${q.code}`);
  }
  assert.deepEqual([s.phase, ids.size], ["ende", 50]);
  const r = await u.ruf("k1", "POST", "live", { anzahl: 50 });
  await u.ruf("k2", "POST", `live/${r.code}/beitreten`);
  await u.ruf("k1", "POST", `live/${r.code}/starten`);
  u.vor(1);
  assert.equal((await u.ruf("k1", "GET", `live/${r.code}`)).phase, "ende");
});

test("Live-Quiz: Aussehen für das Treppchen erst am Ende und nur unter Freunden", async () => {
  const u = aufbau();
  await u.freunde("k1", "k2");
  for (const k of ["k2", "k3"]) u.lern[k] = { settings: { avatar: { fell: "blau" } }, lists: {} };
  const avatar = { fell: "blau" };
  const q = await u.ruf("k1", "POST", "live", { anzahl: 5 });
  for (const k of ["k2", "k3"]) await u.ruf(k, "POST", `live/${q.code}/beitreten`);
  const s = await u.ruf("k1", "POST", `live/${q.code}/starten`);
  assert.ok(s.spieler.every((p) => !p.avatar));
  u.vor(0.5);
  const bei = async (k) => Object.fromEntries((await u.ruf(k, "GET", `live/${q.code}`)).spieler.map((p) => [p.name, p.avatar]));
  assert.deepEqual(await bei("k1"), { Anna: undefined, Ben: avatar, Cem: undefined });
  assert.deepEqual(await bei("k3"), { Anna: undefined, Ben: undefined, Cem: avatar });
});

test("Live-Quiz: nicht geöffnete Berufe bleiben verborgen", async () => {
  const u = await zweiBerufe({ darfBeruf: (k, b) => b === "vt" || k === "k2" });
  const da = async (k) => Object.keys((await u.ruf(k, "GET", "live")).fragen).some((x) => x.startsWith("but"));
  assert.deepEqual([await da("k1"), await da("k2")], [false, true]);
  await assert.rejects(u.ruf("k1", "POST", "live", { lf: "butwiso" }), status(409));
  const q = await u.ruf("k2", "POST", "live", { lf: "butwiso" });
  await assert.rejects(u.ruf("k1", "POST", `live/${q.code}/beitreten`, { trotzdem: true }), (e) => e.status === 409 && !e.grund && !/Beruf/.test(e.message));
});

test("Live-Quiz: nochmal spielen mit derselben Gruppe, gleichen Einstellungen und neuen Fragen", async () => {
  const u = aufbau();
  const runde = async (code, chef) => {
    const ids = [];
    let s = await u.ruf(chef, "POST", `live/${code}/starten`);
    while (s.phase !== "ende") { ids.push(s.frage.id); u.vor((LIVE.bereit + LIVE.sek + LIVE.loesung) / 3600); s = await u.ruf(chef, "GET", `live/${code}`); }
    return ids;
  };
  const q = await u.ruf("k1", "POST", "live", { lf: "lf2", anzahl: 10 });
  for (const k of ["k2", "k3"]) await u.ruf(k, "POST", `live/${q.code}/beitreten`);
  await assert.rejects(u.ruf("k2", "POST", `live/${q.code}/nochmal`), status(409));
  const eins = await runde(q.code, "k1");
  const n = await u.ruf("k2", "POST", `live/${q.code}/nochmal`);
  assert.deepEqual([n.phase, n.lf, n.von, n.runde, n.chef, n.spieler.length], ["warten", "lf2", 10, 2, true, 1]);
  assert.deepEqual((await u.ruf("k1", "GET", `live/${q.code}`)).nochmal, { von: "Ben", dabei: 1 });
  const m = await u.ruf("k1", "POST", `live/${q.code}/nochmal`);
  assert.deepEqual([m.code, m.chef, m.spieler.length], [n.code, false, 2]);
  await assert.rejects(u.ruf("k4", "POST", `live/${q.code}/nochmal`), status(403));
  const zwei = await runde(n.code, "k2");
  assert.equal(new Set([...eins, ...zwei]).size, 20, "keine Frage doppelt");
  // Wer eine Runde ausgelassen hat, landet mit dem alten Ergebnis in der neuesten
  const drei = await u.ruf("k1", "POST", `live/${n.code}/nochmal`);
  assert.equal((await u.ruf("k3", "POST", `live/${q.code}/nochmal`)).code, drei.code);
  assert.equal(drei.von, 10, "sind alle Fragen gespielt, kommen sie wieder dran");
});

test("Konto löschen räumt Freundschaften, Spiele und Turniere auf", async () => {
  const u = aufbau();
  for (const k of ["k2", "k3"]) await u.freunde("k1", k);
  const s = await u.ruf("k1", "POST", "spiele", { art: "rennen", gegner: ["k2"] });
  const t = await u.ruf("k1", "POST", "turniere", { gegner: ["k2", "k3"] });
  await u.ruf("k2", "POST", `turniere/${t.id}/annehmen`);
  await u.ruf("k3", "POST", `turniere/${t.id}/annehmen`);
  await spielen(u, "k1", s.id, 2);
  u.loesche("k2");
  assert.deepEqual((await u.ruf("k1", "GET", "freunde")).freunde.map((x) => x.name), ["Cem"]);
  assert.equal((await u.ruf("k1", "GET", `spiele/${s.id}`)).stand, "abgelaufen");
  for (let i = 0; i < 3; i++) { u.vor(25); u.tick(); }
  assert.equal((await u.ruf("k1", "GET", "spiele")).turniere[0].stand, "fertig");
});

test("Mitteilung „Freunde haben gelernt“: sofort beim Tagesziel, einmal am Tag, beide Seiten müssen zustimmen", async () => {
  const u = aufbau();
  await u.freunde("k1", "k2");
  await u.freunde("k3", "k2");
  await u.freunde("k1", "k4");
  u.gemeldet.length = 0;
  const xp = (n, tag = "2026-12-30") => ({ settings: { gamification: { streak: 1, xpTage: { [tag]: n } } }, lists: {} });
  await u.ruf("k2", "PUT", "freunde/einstellungen", { zeigen: true });
  u.lern.k2 = xp(30);
  u.f().gelernt("k2");
  assert.equal(u.gemeldet.length, 0, "Ziel noch nicht geschafft");
  u.lern.k2 = xp(60);
  u.f().gelernt("k2"); u.f().gelernt("k2");
  assert.deepEqual(u.gemeldet, [["freunde-gelernt", "k1", { gegner: "Ben" }], ["freunde-gelernt", "k3", { gegner: "Ben" }]]);
  u.neustart();
  u.f().gelernt("k2");
  assert.equal(u.gemeldet.length, 2, "auch nach einem Neustart nicht doppelt");
  // Ohne Erlaubnis nichts, auch nicht nachträglich beim Einschalten
  u.lern.k4 = xp(60);
  u.f().gelernt("k4");
  await u.ruf("k4", "PUT", "freunde/einstellungen", { zeigen: true });
  u.f().gelernt("k4");
  assert.equal(u.gemeldet.length, 2);
  u.vor(24);
  u.f().gelernt("k2");
  assert.equal(u.gemeldet.length, 2, "gestern zählt nicht für heute");
  u.lern.k2 = xp(60, "2026-12-31");
  u.f().gelernt("k2");
  assert.equal(u.gemeldet.length, 4);

  const gesendet = [];
  let settings = {};
  const m = erstelleMitteilungen({
    dir: fs.mkdtempSync(path.join(os.tmpdir(), "mitt-")), takt: false, uhr: () => new Date("2026-12-30T17:05:00Z"),
    konto: (id) => ({ id, name: "Anna" }), lernstand: () => ({ settings, lists: {} }), zusatz: (id) => u.f().zusatz(id),
    kanaele: { webpush: { pruefeZiel, senden: async (_, n) => { gesendet.push(n); return "ok"; } } },
  });
  await m.behandle({ method: "POST" }, null, ["geraete"], { id: "k1" }, { json: () => {}, lesen: async () => ({ kanal: "webpush", ziel: { endpoint: "https://web.push.apple.com/Qabcdef", keys: { p256dh: "B".repeat(87), auth: "a".repeat(22) } }, name: "iPhone", zeitzone: "Europe/Berlin", adresse: "https://planer.example.org" }) });
  const melden = () => m.ausloesen("freunde-gelernt", "k1", { werte: { gegner: "Ben" } });
  await melden();
  assert.equal(gesendet.length, 0, "Voreinstellung ist aus");
  settings = { mitteilungen: { an: ["freunde-gelernt"] } };
  await melden();
  assert.equal(gesendet.length, 1);
  assert.match(gesendet[0].titel, /^Ben /);
  // Ereignisse: nicht öfter als sechsmal am Tag
  for (let i = 0; i < 9; i++) await m.ausloesen("spiel-dran", "k1", { werte: { gegner: "Ben", spielname: "Blitzduell" } });
  assert.equal(gesendet.length, 7);
  settings = { mitteilungen: { aus: ["spiel-neu"] } };
  await m.ausloesen("spiel-neu", "k1", { werte: { gegner: "Ben", spielname: "Blitzduell" } });
  assert.equal(gesendet.length, 7);
});

test("Über HTTP: Anmeldung nötig, Zahl in /stand, Freundschaften ziehen mit der Sicherung um", async () => {
  const dirA = fs.mkdtempSync(path.join(os.tmpdir(), "fs-"));
  const server = (dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "fs-"))) => starteServer({ port: 0, dataDir, host: "127.0.0.1", lernen: { adminName: "Momo", adminPasswort: "geheim-123" } });
  const a = await server(dirA), b = await server();
  const ruf = async (s, method, p, token, body) => {
    const r = await fetch(`http://127.0.0.1:${s.port}/api/lernen/${p}`, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: r.status, body: await r.json() };
  };
  const an = async (s, name, passwort) => (await ruf(s, "POST", "anmelden", "", { name, passwort })).body.token;
  try {
    assert.equal((await ruf(a, "GET", "freunde")).status, 401);
    const momo = await an(a, "Momo", "geheim-123");
    const lea = (await ruf(a, "POST", "konten", momo, { name: "Lea", passwort: "lernen-123" })).body;
    const tl = await an(a, "Lea", "lernen-123");
    assert.equal((await ruf(a, "POST", "freunde/anfragen", momo, { konto: lea.id })).status, 200);
    assert.equal((await ruf(a, "GET", "stand", tl)).body.spiele, 1);
    const ich = (await ruf(a, "GET", "ich", momo)).body.konto.id;
    await ruf(a, "POST", `freunde/anfragen/${ich}`, tl, { annehmen: true });
    await ruf(a, "PUT", "freunde/einstellungen", tl, { global: true });
    assert.equal((await ruf(a, "POST", "spiele", momo, { art: "rennen", gegner: [lea.id] })).status, 409, "ohne Aufgaben kein Spiel");
    assert.equal((await ruf(a, "GET", "freunde/quatsch", momo)).status, 404);
    // Speichern des Lernstands prüft das Tagesziel
    const tag = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Berlin" }).format(new Date());
    assert.equal((await ruf(a, "POST", "fortschritt", tl, { settings: { gamification: { streak: 1, xpTage: { [tag]: 60 } } } })).status, 200);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dirA, "lernen", "spiele.json"), "utf8")).gelerntAm, { [lea.id]: tag });
    const sicherung = (await ruf(a, "GET", "sicherung", momo)).body;
    const m2 = await an(b, "Momo", "geheim-123");
    for (let i = 0; i < 2; i++) assert.equal((await ruf(b, "POST", "sicherung", m2, { sicherung })).status, 200);
    const f = (await ruf(b, "GET", "freunde", m2)).body.freunde;
    assert.deepEqual(f.map((x) => x.name), ["Lea"]);
    assert.deepEqual((await ruf(b, "GET", "freunde/scoreboard?art=global", m2)).body.liste.map((x) => x.name), ["Lea"]);
    await ruf(a, "DELETE", `konten/${lea.id}`, momo);
    assert.equal((await ruf(a, "GET", "freunde", momo)).body.freunde.length, 0);
  } finally { await Promise.all([a.stop(), b.stop()]); }
});

test("Spiele: Aussehen für den Duell-Bildschirm nur unter Freunden", async () => {
  const u = aufbau();
  await u.freunde("k1", "k2");
  await u.freunde("k1", "k3");
  const avatar = { fell: "blau" };
  for (const k of ["k1", "k2", "k3"]) u.lern[k] = { settings: { avatar }, lists: {} };
  const s = await u.ruf("k1", "POST", "spiele", { art: "rennen", gegner: ["k2", "k3"] });
  const bei = async (k) => Object.fromEntries((await u.ruf(k, "POST", `spiele/${s.id}/start`)).spiel.spieler.map((p) => [p.name, p.avatar]));
  assert.deepEqual(await bei("k1"), { Anna: avatar, Ben: avatar, Cem: avatar });
  assert.deepEqual(await bei("k2"), { Anna: avatar, Ben: avatar, Cem: undefined });
});

// ---- Brettspiel „Der Weg zur Show“ ----
const folge = (...w) => () => (w.length ? w.shift() : 0);
const wurf = (n) => (n - 0.5) / 6;
test("Brettspiel: Felder, Fragen, Pause und Ziel", () => {
  const neu = (feld = 0, ids = ["a", "b"]) => { const b = neuesBrett(ids); b.spieler.a.feld = feld; return b; };
  const nach = (feld, n, ...mehr) => { const b = neu(feld); wuerfeln(b, BANK, folge(wurf(n), ...mehr)); return [b.zuege[0].art, b.zuege[0].auf, b.zuege[0].nach, b.spieler.a.feld]; };
  assert.deepEqual(nach(0, 2), ["leiter", 2, 10, 10]);
  assert.deepEqual(nach(17, 1), ["kabel", 18, 11, 11]);
  assert.deepEqual(nach(5, 2, 0.2), ["panne", 7, 4, 4]);
  assert.deepEqual(nach(0, 3), ["frei", 3, 3, 3]);
  assert.deepEqual(nach(25, 6), ["ziel", 27, 27, 27], "genau treffen muss man nicht");
  // Frage: bleibt offen, die Lösung kommt erst nach der Antwort und nur zur Person selbst
  const b = neu(0);
  wuerfeln(b, BANK, folge(wurf(1)));
  assert.deepEqual([b.zuege[0].art, b.zuege[0].nach], ["frage", undefined]);
  const offen = brettAnsicht(b, ["a", "b"], "a");
  assert.ok(offen.fragt && offen.frage.q && !("a" in offen.frage));
  assert.equal(brettAnsicht(b, ["a", "b"], "b").frage, undefined);
  beantworten(b, b.frage.a);
  assert.deepEqual([b.spieler.a.feld, b.spieler.a.richtig, brettAnsicht(b, ["a", "b"], "a").frage.a], [3, 1, b.frage.a]);
  const c = neu(11);
  wuerfeln(c, BANK, folge(wurf(1)));
  beantworten(c, "falsch 1");
  assert.deepEqual([c.spieler.a.feld, c.zuege[0].ok], [12, false]);
  // Kaffeepause: einmal übersprungen
  const d = neu(11);
  wuerfeln(d, BANK, folge(wurf(2)));
  weitergeben(d, ["a", "b"], ["a", "b"]);
  assert.equal(d.dran, "b");
  wuerfeln(d, BANK, folge(wurf(3)));
  weitergeben(d, ["a", "b"], ["a", "b"]);
  assert.deepEqual([d.dran, d.zuege[1].ausgesetzt], ["b", ["a"]]);
  wuerfeln(d, BANK, folge(wurf(2)));
  weitergeben(d, ["a", "b"], ["a", "b"]);
  assert.equal(d.dran, "a");
});

// Einen ganzen Zug spielen, Fragen richtig beantworten
const brettZug = async (u, k, id) => {
  const s = await u.ruf(k, "GET", `spiele/${id}`);
  const nr = s.brett.nr + 1;
  const n = await u.ruf(k, "POST", `spiele/${id}/wuerfeln`, { nr });
  return n.brett.frage && n.brett.fragt && n.dran ? u.ruf(k, "POST", `spiele/${id}/antworten`, { nr, antwort: BANK[n.brett.frage.id].a }) : n;
};
test("Brettspiel gegen Freunde: reihum bis ins Ziel, mit Mitteilungen und Bilanz", async () => {
  const u = aufbau();
  await u.freunde("k1", "k2"); await u.freunde("k1", "k3");
  assert.equal((await u.ruf("k1", "GET", "freunde")).brett, true);
  u.gemeldet.length = 0;
  let s = await u.ruf("k1", "POST", "spiele", { art: "brett", gegner: ["k2", "k3"] });
  const { id } = s;
  assert.deepEqual(u.gemeldet.map((x) => x.slice(0, 2)), [["spiel-neu", "k2"], ["spiel-neu", "k3"]]);
  assert.deepEqual(s.brett.spieler.map((p) => p.figur), ["antje", "fisch", "helm"]);
  // Figur: nur eine freie und nur vor dem ersten Wurf
  await assert.rejects(u.ruf("k2", "POST", `spiele/${id}/figur`, { figur: "antje" }), status(409));
  await assert.rejects(u.ruf("k2", "POST", `spiele/${id}/figur`, { figur: "toString" }), status(400));
  assert.equal((await u.ruf("k2", "POST", `spiele/${id}/figur`, { figur: "mikro" })).brett.spieler[1].figur, "mikro");
  await assert.rejects(u.ruf("k2", "POST", `spiele/${id}/wuerfeln`, { nr: 1 }), status(409));
  await assert.rejects(u.ruf("k4", "POST", `spiele/${id}/wuerfeln`, { nr: 1 }), status(404));
  await assert.rejects(u.ruf("k1", "POST", `spiele/${id}/start`, {}), status(409)); // alte App: Hinweis statt Absturz
  // Doppelt abgeschickt zählt einmal
  const eins = await u.ruf("k1", "POST", `spiele/${id}/wuerfeln`, { nr: 1 });
  const zwei = await u.ruf("k1", "POST", `spiele/${id}/wuerfeln`, { nr: 1 });
  assert.deepEqual([zwei.brett.nr, zwei.brett.zuege], [1, eins.brett.zuege]);
  if (eins.brett.fragt) {
    await assert.rejects(u.ruf("k1", "POST", `spiele/${id}/wuerfeln`, { nr: 2 }), status(409));
    await assert.rejects(u.ruf("k1", "POST", `spiele/${id}/antworten`, { nr: 1, antwort: "quatsch" }), status(400));
    const r = await u.ruf("k1", "POST", `spiele/${id}/antworten`, { nr: 1, antwort: BANK[eins.brett.frage.id].a });
    assert.deepEqual((await u.ruf("k1", "POST", `spiele/${id}/antworten`, { nr: 1, antwort: "falsch 1" })).brett.zuege, r.brett.zuege);
  }
  u.neustart();
  for (let i = 0; i < 200; i++) {
    s = await u.ruf("k1", "GET", `spiele/${id}`);
    if (s.stand !== "laeuft") break;
    await brettZug(u, ["k1", "k2", "k3"][s.brett.dran], id);
    u.vor(0.1);
  }
  assert.equal(s.stand, "fertig");
  const sieger = s.spieler.filter((p) => p.sieger);
  assert.equal(sieger.length, 1);
  assert.equal(sieger[0].ergebnis.punkte, 27);
  assert.ok(u.gemeldet.some((x) => x[0] === "spiel-dran" && x[2].spielname === "Der Weg zur Show"));
  assert.equal((await u.ruf("k1", "GET", "freunde/scoreboard")).liste.reduce((n, x) => n + x.siege, 0), 1);
  await assert.rejects(u.ruf("k1", "POST", `spiele/${id}/wuerfeln`, { nr: 999 }), status(409));
});

test("Brettspiel: Frist überspringt, nach zweimal ist die Person raus, und wer zuschaut, wird nicht angestupst", async () => {
  const u = aufbau();
  await u.freunde("k1", "k2"); await u.freunde("k1", "k3");
  const { id } = await u.ruf("k1", "POST", "spiele", { art: "brett", gegner: ["k2", "k3"] });
  u.gemeldet.length = 0;
  await u.ruf("k2", "GET", `spiele/${id}`); // schaut zu
  await brettZug(u, "k1", id);
  assert.deepEqual(u.gemeldet, []);
  u.vor(1 / 60); u.tick(); // hat doch zugemacht: eine Minute später kommt sie
  assert.deepEqual(u.gemeldet.map((x) => x.slice(0, 2)), [["spiel-dran", "k2"]]);
  u.vor(49); u.tick();
  let s = await u.ruf("k1", "GET", `spiele/${id}`);
  assert.deepEqual([s.brett.dran, s.brett.zuege.at(-1).art], [2, "verpasst"]);
  u.vor(49); u.tick(); // k3 fehlt
  await brettZug(u, "k1", id);
  s = await u.ruf("k1", "GET", `spiele/${id}`);
  if (s.brett.dran === 0) { await brettZug(u, "k1", id); }
  u.vor(49); u.tick(); // k2 fehlt zum zweiten Mal
  s = await u.ruf("k1", "GET", `spiele/${id}`);
  assert.equal(s.spieler[1].abgelehnt, true);
  // Steigt auch k3 aus, ist es ohne echte Gegner vorbei, und niemand gewinnt
  await u.ruf("k3", "POST", `spiele/${id}/ablehnen`, {});
  assert.equal((await u.ruf("k1", "GET", `spiele/${id}`)).stand, "abgelaufen");
});

test("Brettspiel zwischen Berufen: jede Person bekommt Fragen aus ihrem Beruf", async () => {
  const bank = { ...BANK, ...Object.fromEntries(Array.from({ length: 10 }, (_, i) => mc(i, "but2")).map((a) => [a.id, a])) };
  const u = aufbau({ bank });
  u.lern.k2 = { settings: { beruf: "but" }, lists: {} };
  await u.freunde("k1", "k2");
  const { id } = await u.ruf("k1", "POST", "spiele", { art: "brett", gegner: ["k2"] });
  const lfs = [[], []];
  for (let i = 0; i < 100; i++) {
    const s = await u.ruf("k1", "GET", `spiele/${id}`);
    if (s.stand !== "laeuft") break;
    const k = s.brett.dran, nr = s.brett.nr + 1;
    const n = await u.ruf("k" + (k + 1), "POST", `spiele/${id}/wuerfeln`, { nr });
    if (n.brett.fragt) { lfs[k].push(n.brett.frage.lf); await u.ruf("k" + (k + 1), "POST", `spiele/${id}/antworten`, { nr, antwort: "falsch 1" }); }
  }
  assert.ok(lfs[0].length && lfs[1].length);
  assert.ok(lfs[0].every((x) => !x.startsWith("but")) && lfs[1].every((x) => x === "but2"));
});

// ---- Abwechslung ----
test("Spielbar: Ausgangslage steht über der Frage, Verbinden ergibt je Paar eine Frage", () => {
  const sz = { ...mc(1, "lf1"), kontext: "Open Air bei Regen." };
  assert.ok(!schnell(sz), "ohne Ausgangslage unverständlich");
  assert.equal(spielbar(sz)[0].q, "Open Air bei Regen.\nFrage lf1 1?");
  assert.ok(schnell(spielbar(sz)[0]));
  assert.ok(!schnell(spielbar({ ...sz, kontext: "Last {{m}} kg." })[0]), "gezogene Zahlen gehen im Spiel nicht");
  const v = { id: "v", type: "verbinden", lf: "lf1", topic: "T", q: "Was passt?", paare: [["A", "1"], ["B", "2"], ["C", "3"], ["D", "4"], ["E", "5"], ["F", "1"]].map(([l, r]) => ({ l, r })) };
  const l = spielbar(v);
  assert.equal(l.length, 6);
  for (const a of l) {
    const x = abzug(a, Math.random);
    assert.equal(x.id, "v");
    assert.equal(x.a, v.paare[x.teil].r);
    assert.equal(x.q, `Was passt?\n${v.paare[x.teil].l}`);
    assert.equal(x.optionen.length, 4);
    assert.equal(new Set(x.optionen).size, 4);
    assert.ok(x.optionen.includes(x.a) && x.optionen.every((o) => v.paare.some((p) => p.r === o)));
  }
  assert.deepEqual(spielbar({ ...v, paare: [{ l: "A", r: "ja" }, { l: "B", r: "nein" }, { l: "C", r: "ja" }] }), [], "nur zwei verschiedene Antworten");
  // In einem Spiel erst jede Aufgabe einmal
  const bank = { v, ...Object.fromEntries([1, 2, 3].map((i) => [mc(i, "lf1").id, mc(i, "lf1")])) };
  for (let i = 0; i < 20; i++) assert.equal(new Set(vieleFragen(bank, 4).map((x) => x.id)).size, 4);
});

test("Ziehen: nie Gespieltes zuerst, dann das am längsten Vergangene, dieses Spiel zuletzt", () => {
  const l = Array.from({ length: 8 }, (_, i) => mc(i, "lf1"));
  const ohne = new Map([[l[0].id, 10], [l[1].id, 20], [l[2].id, 30], [l[3].id, 40], [l[4].id, Infinity]]);
  for (let i = 0; i < 20; i++) {
    const nr = zieh(l, 8, Math.random, ohne).map((a) => l.indexOf(a));
    assert.deepEqual(nr.slice(0, 3).sort(), [5, 6, 7]);
    assert.deepEqual(nr.slice(3, 5).sort(), [0, 1]);
    assert.deepEqual(nr.slice(5, 7).sort(), [2, 3]);
    assert.equal(nr[7], 4);
  }
});

test("Gemeinsame Fragen: auch mit viel Gespieltem gleich viele je Beruf", () => {
  const bank = Object.fromEntries([
    ...Array.from({ length: 30 }, (_, i) => mc(i, "lf8", { topic: "Mikrofone und Funk" })),
    ...Array.from({ length: 6 }, (_, i) => mc(i, "but2", { topic: "Mikrofone und Mischpulte" })),
  ].map((a) => [a.id, a]));
  const ohne = new Map(Array.from({ length: 6 }, (_, i) => [`mbut2-${i}`, i]));
  const f = gemeinsameFragen(bank, ["vt", "but"], 8, { ohne });
  assert.equal(f.filter((x) => x.id.startsWith("mbut2")).length, 4);
  assert.equal(new Set(f.map((x) => x.id)).size, 8);
});

test("Spiele: Gespieltes kommt erst wieder, wenn alles dran war, auch nach einem Neustart und für andere Gegner", async () => {
  const u = aufbau();
  await u.freunde("k1", "k2");
  await u.freunde("k1", "k3");
  const spielen = async (art, a, b) => {
    const s = await u.ruf(a, "POST", "spiele", { art, gegner: [b] });
    const { fragen } = await u.ruf(a, "POST", `spiele/${s.id}/start`, {});
    for (const k of [a, b]) { await u.ruf(k, "POST", `spiele/${s.id}/start`, {}); await u.ruf(k, "POST", `spiele/${s.id}/antworten`, { antworten: fragen.map((f) => f.a), sek: 60, zeiten: [] }); }
    u.vor(1);
    return fragen.map((f) => f.id);
  };
  const erste = await spielen("leiter", "k1", "k2");
  const zweite = await spielen("leiter", "k1", "k3");
  assert.ok(!zweite.some((x) => erste.includes(x)), "k1 hatte die Fragen schon");
  u.neustart();
  const dritte = await spielen("leiter", "k2", "k1");
  assert.ok(!dritte.some((x) => [...erste, ...zweite].includes(x)), "auch nach dem Neustart");
  // Ohne die neue Datei wird sie aus den letzten Spielen aufgebaut
  fs.rmSync(path.join(u.dir, "gespielt.json"));
  u.neustart();
  const vierte = await spielen("leiter", "k1", "k2");
  assert.ok(!vierte.some((x) => [...erste, ...zweite, ...dritte].includes(x)));
  // Zwei offene Spiele gleichzeitig teilen sich keine Fragen
  const a = await u.ruf("k2", "POST", "spiele", { art: "leiter", gegner: ["k1"] }), b = await u.ruf("k2", "POST", "spiele", { art: "leiter", gegner: ["k1"] });
  const ids = async (s) => (await u.ruf("k2", "POST", `spiele/${s.id}/start`, {})).fragen.map((f) => f.id);
  const [x, y] = [await ids(a), await ids(b)];
  assert.ok(!x.some((i) => y.includes(i)));
  u.loesche("k1");
  assert.ok(!("k1" in JSON.parse(fs.readFileSync(path.join(u.dir, "gespielt.json"), "utf8"))), "mit dem Konto gelöscht");
});

test("Rennen: nur beantwortete Fragen gelten als gespielt", async () => {
  const u = aufbau();
  await u.freunde("k1", "k2");
  const s = await u.ruf("k1", "POST", "spiele", { art: "rennen", gegner: ["k2"] });
  const { fragen } = await u.ruf("k1", "POST", `spiele/${s.id}/start`, {});
  await u.ruf("k1", "POST", `spiele/${s.id}/antworten`, { antworten: [fragen[0].a, fragen[1].a, "daneben"], zeiten: [1, 1, 1] });
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(path.join(u.dir, "gespielt.json"), "utf8")).k1).sort(), fragen.slice(0, 3).map((f) => f.id).sort());
});
