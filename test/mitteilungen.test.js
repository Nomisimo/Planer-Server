import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { starteServer } from "../src/server.js";
import { erstelleMitteilungen, kontaktAus } from "../src/mitteilungen/index.js";
import { INHALTE } from "../src/mitteilungen/inhalte.js";
import { pruefeInhalte, ZIELE } from "../src/mitteilungen/pruefen.js";
import { fakten, spielstand, serie, zielGeschafft, passt, fuellen, ortszeit } from "../src/mitteilungen/fakten.js";
import { faellige } from "../src/mitteilungen/zeitplan.js";
import { erstelleWebpush, pruefeZiel } from "../src/mitteilungen/kanaele/webpush.js";

const TZ = "Europe/Berlin";
const ziel = (n = 1) => ({ endpoint: `https://web.push.apple.com/QK${n}abcdef`, keys: { p256dh: "B".repeat(87), auth: "a".repeat(22) } });
// Berlin im Winter: UTC+1
const um = (tag, hhmm, off = 1) => { const [h, m] = hhmm.split(":").map(Number); return new Date(Date.UTC(...tag.split("-").map((x, i) => (i === 1 ? x - 1 : +x)), h - off, m)); };

// Ein Konto, das heute nicht gelernt hat, gestern schon (Serie 3), Prüfung in 30 Tagen
const stand = (extra = {}) => ({
  settings: {
    examDay: "2026-02-14",
    minuten: 25,
    gamification: { streak: 3, lastStreakDate: "2026-01-14", xpTage: { "2026-01-14": 60 } },
    ...extra,
  },
  lists: { state: {}, cards: {}, days: { "2026-01-14": { n: 12, ok: 10 } } },
});

// Kanal zum Testen: merkt sich alles, Antworten nach Wunsch
const fakeKanal = () => {
  const k = { id: "webpush", pruefeZiel, gesendet: [], antwort: () => "ok" };
  k.senden = async (z, n) => { k.gesendet.push({ ziel: z, n }); return k.antwort(z, n); };
  return k;
};

const aufbau = ({ lern = () => stand(), inhalte, dir } = {}) => {
  dir = dir || fs.mkdtempSync(path.join(os.tmpdir(), "mitt-"));
  const kanal = fakeKanal();
  let jetzt = um("2026-01-15", "17:00");
  const m = erstelleMitteilungen({
    dir, lernstand: lern, konto: (id) => (id.startsWith("k") ? { id, name: "Lea" } : null),
    kanaele: { webpush: kanal }, uhr: () => jetzt, takt: false, push: inhalte ? { inhalte } : {},
  });
  const geraet = (konto = "k1", n = 1, zeitzone = TZ) => m.behandle(
    { method: "POST" }, null, ["geraete"], { id: konto },
    { json: (_r, s, b) => { geraet.letzte = { s, b }; }, lesen: async () => ({ kanal: "webpush", ziel: ziel(n), name: "iPhone", zeitzone, adresse: "https://planer.example.org" }) },
  ).then(() => geraet.letzte.b);
  return { m, kanal, dir, geraet, setze: (d) => { jetzt = d; } };
};

test("Mitteilungen: jeder eingebaute Inhalt ist gültig, jedes Ziel ist eine Seite der App", () => {
  assert.deepEqual(pruefeInhalte(INHALTE), []);
  for (const e of INHALTE) assert.ok(ZIELE.includes(e.ziel), e.id);
  assert.ok(pruefeInhalte([{ ...INHALTE[0], zeit: "23:00" }]).length, "Ruhezeit");
  assert.ok(pruefeInhalte([{ ...INHALTE[0], ziel: "irgendwo" }]).length, "Ziel");
  assert.ok(pruefeInhalte([{ ...INHALTE[0], wenn: { gibtsNicht: 1 } }]).length, "Wert");
  assert.ok(pruefeInhalte([{ ...INHALTE[0], texte: [{ titel: "x", text: "{falsch}" }] }]).length, "Platzhalter");
  assert.ok(pruefeInhalte([INHALTE[0], INHALTE[0]]).length, "doppelt");
});

// Gleiche Fälle stehen im Klausurplaner (test/mitteilungen-fakten.test.mjs) gegen src/gamification.js
export const SERIE_FAELLE = [
  { name: "gestern gezählt", g: { streak: 4, lastStreakDate: "2026-01-14", xpTage: {} }, heute: "2026-01-15", serie: 4, ziel: false },
  { name: "heute gezählt", g: { streak: 5, lastStreakDate: "2026-01-15", xpTage: { "2026-01-15": 20 } }, heute: "2026-01-15", serie: 5, ziel: true },
  { name: "vorgestern: verfallen", g: { streak: 9, lastStreakDate: "2026-01-13", xpTage: {} }, heute: "2026-01-15", serie: 0, ziel: false },
  { name: "50 XP heute, noch nicht gezählt", g: { streak: 2, lastStreakDate: "2026-01-14", xpTage: { "2026-01-15": 50 } }, heute: "2026-01-15", serie: 2, ziel: true },
  { name: "49 XP heute", g: { streak: 2, lastStreakDate: "2026-01-14", xpTage: { "2026-01-15": 49 } }, heute: "2026-01-15", serie: 2, ziel: false },
  { name: "Monatswechsel", g: { streak: 7, lastStreakDate: "2026-02-28", xpTage: {} }, heute: "2026-03-01", serie: 7, ziel: false },
];

test("Mitteilungen: Serie und Tagesziel wie in der App", () => {
  for (const f of SERIE_FAELLE) {
    const g = spielstand({ gamification: f.g }, {}, f.heute);
    assert.equal(serie(g, f.heute), f.serie, f.name);
    assert.equal(zielGeschafft(g, f.heute), f.ziel, f.name);
  }
  // Ohne gespeicherten Spielstand: aus den Lerntagen, ab gestern
  const g = spielstand({}, { "2026-01-13": { n: 3 }, "2026-01-14": { n: 1, ok: 1 }, "2026-01-15": { n: 2 } }, "2026-01-15");
  assert.equal(g.streak, 2);
  assert.equal(serie(g, "2026-01-15"), 2);
});

test("Mitteilungen: Werte, Bedingungen und Platzhalter", () => {
  const f = fakten({ jetzt: um("2026-01-15", "17:00"), zeitzone: TZ, lernstand: stand({ antje: true, vorrat: { schutz: 2 } }), name: "Lea" });
  assert.equal(f.datum, "2026-01-15");
  assert.equal(f.wochentag, 4);
  assert.equal(f.serie, 3);
  assert.equal(f.schutz, 2);
  assert.equal(f.tageBisPruefung, 30);
  assert.equal(f.tageOhneLernen, 1);
  assert.equal(f.minuten, 25);
  assert.equal(fakten({ jetzt: um("2026-01-15", "17:00"), zeitzone: TZ, lernstand: stand({ vorrat: { schutz: 2 } }) }).schutz, 0, "ohne Antje-Modus kein Schutz");
  assert.equal(fakten({ jetzt: um("2026-01-15", "17:00"), zeitzone: TZ, lernstand: { settings: {}, lists: {} } }).tageBisPruefung, undefined);
  assert.ok(passt({ serie: { ab: 2 }, tageBisPruefung: { in: [30] }, zielGeschafft: false }, f));
  assert.ok(!passt({ tageBisPruefung: { bis: 5 } }, f));
  assert.ok(!passt({ unbekannt: 1 }, f), "unbekannter Wert: nicht erfüllt");
  assert.equal(fuellen("Noch {tageBisPruefung|Tag|Tage}", { tageBisPruefung: 1 }), "Noch 1 Tag");
  assert.equal(fuellen("Noch {tageBisPruefung|Tag|Tage}", { tageBisPruefung: 7 }), "Noch 7 Tage");
  // Fällige Wiederholungen: nur sichtbare Aufgaben
  const lern = { settings: {}, lists: { state: { a: { fsrs: { due: "2026-01-01T00:00:00Z" } }, b: { fsrs: { due: "2026-01-01T00:00:00Z" } }, c: { hidden: true, fsrs: { due: "2026-01-01T00:00:00Z" } }, d: { fsrs: { due: "2027-01-01T00:00:00Z" } } } } };
  assert.equal(fakten({ jetzt: um("2026-01-15", "17:00"), zeitzone: TZ, lernstand: lern, aufgaben: { a: { id: "a" }, b: { id: "b", verborgen: true }, c: { id: "c" }, d: { id: "d" } } }).faellig, 1);
});

test("Mitteilungen: jeder Inhalt kommt genau dann, wenn seine Bedingung passt", () => {
  const plan = (zeit, lern, gesendet = []) => faellige({ jetzt: um("2026-01-15", zeit), zeitzone: TZ, inhalte: INHALTE, lernstand: lern, name: "Lea", gesendet }).map((n) => n.inhalt);
  assert.deepEqual(plan("16:59", stand()), []);
  assert.deepEqual(plan("17:00", stand()), ["lernzeit"]);
  assert.deepEqual(plan("18:00", stand()), ["lernzeit"]);
  assert.deepEqual(plan("18:01", stand()), [], "mehr als 60 Minuten vorbei");
  assert.deepEqual(plan("17:30", stand({ gamification: { streak: 3, lastStreakDate: "2026-01-15", xpTage: {} } })), [], "Tagesziel geschafft");
  assert.deepEqual(plan("20:00", stand()), ["serie-gefahr"]);
  assert.deepEqual(plan("20:00", stand({ antje: true, vorrat: { schutz: 1 } })), [], "Serienschutz da");
  assert.deepEqual(plan("20:00", stand({ gamification: { streak: 1, lastStreakDate: "2026-01-14", xpTage: {} } })), [], "Serie zu kurz");
  assert.deepEqual(plan("09:00", stand()), ["pruefung"], "30 Tage vorher");
  assert.deepEqual(plan("09:00", stand({ examDay: "2026-02-13" })), [], "29 Tage vorher");
  // Lange nicht gelernt: keine Erinnerung mehr
  const alt = stand();
  alt.lists.days = { "2026-01-01": { n: 3 } };
  alt.settings.gamification = { streak: 0, lastStreakDate: "2026-01-01", xpTage: {} };
  assert.deepEqual(plan("17:00", alt), []);
  // Text mit Zahlen und Antje
  const [n] = faellige({ jetzt: um("2026-01-15", "20:00"), zeitzone: TZ, inhalte: INHALTE, lernstand: stand(), name: "Lea" });
  assert.match(`${n.titel} ${n.text}`, /3 Tage/);
  assert.doesNotMatch(`${n.titel} ${n.text}`, /[{}]|undefined/);
  const [a] = faellige({ jetzt: um("2026-01-15", "20:00"), zeitzone: TZ, inhalte: INHALTE, lernstand: stand({ antje: true }), name: "Lea" });
  assert.match(a.titel, /Lea/);
  const [ohneName] = faellige({ jetzt: um("2026-01-15", "20:00"), zeitzone: TZ, inhalte: INHALTE, lernstand: stand({ antje: true }), name: "" });
  assert.doesNotMatch(ohneName.titel, /Moin\s*$/, "ohne Namen der normale Text");
});

test("Mitteilungen: Tageslimit, wichtig, Ruhezeit, Prüfungstag, ausgeschaltet und eigene Uhrzeit", () => {
  const inhalte = [
    { id: "a", titel: "A", zeit: "10:00", wenn: {}, texte: [{ titel: "A", text: "a" }], ziel: "heute" },
    { id: "b", titel: "B", zeit: "10:00", wenn: {}, texte: [{ titel: "B", text: "b" }], ziel: "heute" },
    { id: "c", titel: "C", zeit: "10:00", wenn: {}, texte: [{ titel: "C", text: "c" }], ziel: "heute" },
    { id: "w", titel: "W", zeit: "10:00", wenn: {}, texte: [{ titel: "W", text: "w" }], ziel: "heute", wichtig: true },
    { id: "n", titel: "N", zeit: "21:30", wenn: {}, texte: [{ titel: "N", text: "n" }], ziel: "heute", nachPruefung: true, zeitWaehlbar: true },
  ];
  assert.deepEqual(pruefeInhalte(inhalte), []);
  const plan = (zeit, lern, gesendet = [], tag = "2026-01-15") => faellige({ jetzt: um(tag, zeit), zeitzone: TZ, inhalte, lernstand: lern, gesendet }).map((n) => n.inhalt);
  assert.deepEqual(plan("10:00", stand()), ["a", "b", "w"], "höchstens 2, wichtig zählt nicht, Reihenfolge der Liste");
  assert.deepEqual(plan("10:30", stand(), [{ inhalt: "a", datum: "2026-01-15", auto: true }]), ["b", "w"], "einmal am Tag");
  assert.deepEqual(plan("10:30", stand(), [{ inhalt: "a", datum: "2026-01-15", auto: true }, { inhalt: "x", datum: "2026-01-15", auto: true }]), ["w"]);
  assert.deepEqual(plan("10:30", stand(), [{ inhalt: "a", datum: "2026-01-14", auto: true }, { inhalt: "b", datum: "2026-01-14", auto: true }]), ["a", "b", "w"], "gestern zählt nicht");
  assert.deepEqual(plan("10:00", stand({ mitteilungen: { aus: ["a", "w"] } })), ["b", "c"], "ausgeschaltet");
  assert.deepEqual(plan("22:10", stand()), [], "Ruhezeit");
  assert.deepEqual(plan("21:30", stand()), ["n"]);
  assert.deepEqual(plan("22:00", stand({ mitteilungen: { zeiten: { n: "21:00" } } })), [], "Ruhezeit auch mit eigener Uhrzeit");
  assert.deepEqual(plan("21:00", stand({ mitteilungen: { zeiten: { n: "21:00" } } })), ["n"], "eigene Uhrzeit");
  assert.deepEqual(plan("21:30", stand({ mitteilungen: { zeiten: { n: "21:00" } } })), ["n"]);
  assert.deepEqual(plan("10:00", stand({ mitteilungen: { zeiten: { a: "11:00" } } })), ["a", "b", "w"], "Uhrzeit nur, wo wählbar");
  assert.deepEqual(plan("21:00", stand({ mitteilungen: { zeiten: { n: "23:30" } } })), [], "ungültige Uhrzeit: die vorgegebene");
  // Prüfungstag selbst noch, danach nur nachPruefung
  assert.deepEqual(plan("10:00", stand({ examDay: "2026-01-15" })), ["a", "b", "w"]);
  assert.deepEqual(plan("10:00", stand({ examDay: "2026-01-14" })), []);
  assert.deepEqual(plan("21:30", stand({ examDay: "2026-01-14" })), ["n"]);
});

test("Mitteilungen: Zeitzone und Sommerzeit", () => {
  // 29.03.2026: Berlin stellt um, 17:00 ist dann 15:00 UTC
  assert.equal(ortszeit(new Date("2026-03-28T16:00:00Z"), TZ).minute, 17 * 60);
  assert.equal(ortszeit(new Date("2026-03-29T15:00:00Z"), TZ).minute, 17 * 60);
  const lern = stand({ examDay: "2026-06-01", gamification: { streak: 3, lastStreakDate: "2026-03-28", xpTage: {} } });
  lern.lists.days = { "2026-03-28": { n: 3 } };
  const plan = (iso, zeitzone = TZ) => faellige({ jetzt: new Date(iso), zeitzone, inhalte: INHALTE, lernstand: lern }).map((n) => n.inhalt);
  assert.deepEqual(plan("2026-03-29T14:59:00Z"), []);
  assert.deepEqual(plan("2026-03-29T15:00:00Z"), ["lernzeit"]);
  // Andere Zeitzone: 17:00 in New York
  assert.deepEqual(plan("2026-03-29T15:00:00Z", "America/New_York"), []);
  assert.deepEqual(plan("2026-03-29T21:00:00Z", "America/New_York"), ["lernzeit"]);
  // Datumsgrenze: 00:30 UTC ist in Berlin schon der nächste Tag
  assert.equal(ortszeit(new Date("2026-01-14T23:30:00Z"), TZ).datum, "2026-01-15");
});

test("Mitteilungen: Verteiler sendet einmal am Tag, auch nach Neustart mitten in der Minute", async () => {
  const u = aufbau();
  const g = await u.geraet();
  assert.ok(g.id);
  assert.equal(g.ziel, undefined, "keine Zieladresse nach außen");
  await u.m.tick();
  assert.equal(u.kanal.gesendet.length, 1);
  const n = u.kanal.gesendet[0].n;
  assert.equal(n.inhalt, "lernzeit");
  assert.equal(n.adresse, "https://planer.example.org/lernen#heute");
  assert.ok(n.ablauf > Date.parse("2026-01-15T16:00:00Z"));
  await u.m.tick();
  assert.equal(u.kanal.gesendet.length, 1, "kein zweites Mal");

  // Neustart: gemerkt wird vor dem Senden, also auch wenn das Senden nie fertig wurde
  const u2 = aufbau({ dir: u.dir });
  u2.kanal.antwort = () => new Promise(() => {}); // hängt
  u2.setze(um("2026-01-15", "20:00"));
  u2.m.tick();
  await new Promise((r) => setImmediate(r));
  assert.equal(u2.kanal.gesendet.length, 1);
  const u3 = aufbau({ dir: u.dir });
  u3.setze(um("2026-01-15", "20:00"));
  await u3.m.tick();
  assert.equal(u3.kanal.gesendet.length, 0, "nach Neustart nicht nochmal");
  const datei = JSON.parse(fs.readFileSync(path.join(u.dir, "mitteilungen.json"), "utf8"));
  assert.deepEqual(datei.gesendet.map((x) => x.inhalt), ["lernzeit", "serie-gefahr"]);
});

test("Mitteilungen: 410 löscht das Gerät, 503 versucht es wieder, 403 löscht nichts", async () => {
  const u = aufbau();
  await u.geraet("k1", 1);
  u.kanal.antwort = () => "weg";
  await u.m.tick();
  const ansicht = () => { let b; u.m.behandle({ method: "GET" }, null, [], { id: "k1" }, { json: (_r, _s, x) => { b = x; } }); return b; };
  assert.equal(ansicht().geraete.length, 0);

  const v = aufbau();
  await v.geraet("k1", 2);
  let n = 0;
  v.kanal.antwort = () => (++n < 3 ? "spaeter" : "ok");
  await v.m.tick();
  assert.equal(v.kanal.gesendet.length, 1);
  v.setze(um("2026-01-15", "17:01"));
  await v.m.tick();
  assert.equal(v.kanal.gesendet.length, 2, "nach 1 Minute");
  v.setze(um("2026-01-15", "17:05"));
  await v.m.tick();
  assert.equal(v.kanal.gesendet.length, 2, "nächster Versuch erst nach 5 Minuten");
  v.setze(um("2026-01-15", "17:06"));
  await v.m.tick();
  assert.equal(v.kanal.gesendet.length, 3);
  v.setze(um("2026-01-15", "17:30"));
  await v.m.tick();
  assert.equal(v.kanal.gesendet.length, 3, "zugestellt, nichts mehr");

  const w = aufbau();
  await w.geraet("k1", 3);
  w.kanal.antwort = () => "fehler";
  await w.m.tick();
  w.setze(um("2026-01-15", "17:20"));
  await w.m.tick();
  assert.equal(w.kanal.gesendet.length, 1, "kein neuer Versuch");
  let b; w.m.behandle({ method: "GET" }, null, [], { id: "k1" }, { json: (_r, _s, x) => { b = x; } });
  assert.equal(b.geraete.length, 1, "Gerät bleibt");
});

test("Mitteilungen: ein neuer Inhalt ist nur ein Eintrag, er steht in der Liste und wird gesendet", async () => {
  const neu = { id: "wochenstart", titel: "Wochenstart", info: "Montags früh", zeit: "08:00", wenn: { wochentag: 4 }, texte: [{ titel: "Neue Woche", text: "Noch {tageBisPruefung|Tag|Tage}." }], ziel: "lernfelder" };
  const u = aufbau({ inhalte: [...INHALTE, neu] });
  await u.geraet();
  let b; u.m.behandle({ method: "GET" }, null, [], { id: "k1" }, { json: (_r, _s, x) => { b = x; } });
  assert.ok(b.inhalte.some((e) => e.id === "wochenstart" && e.titel === "Wochenstart"));
  assert.ok(!b.inhalte.some((e) => e.id === "test"), "Test hat keinen Schalter");
  u.setze(um("2026-01-15", "08:00"));
  await u.m.tick();
  assert.deepEqual(u.kanal.gesendet.map((x) => [x.n.inhalt, x.n.text]), [["wochenstart", "Noch 30 Tage."]]);
  assert.throws(() => aufbau({ inhalte: [...INHALTE, { ...neu, ziel: "gibtsnicht" }] }), /ungültig/);
});

test("Mitteilungen: Web Push nimmt nur bekannte Dienste, Nutzlast und Fehler", async () => {
  assert.ok(pruefeZiel(ziel()));
  assert.ok(pruefeZiel({ ...ziel(), endpoint: "https://fcm.googleapis.com/fcm/send/abc" }));
  assert.ok(pruefeZiel({ ...ziel(), endpoint: "https://updates.push.services.mozilla.com/wpush/v2/x" }));
  for (const e of ["http://web.push.apple.com/x", "https://evil.example.org/x", "https://push.apple.com.evil.org/x", "https://web.push.apple.com:8443/x", "https://user@web.push.apple.com/x", "https://127.0.0.1/x"]) {
    assert.ok(!pruefeZiel({ ...ziel(), endpoint: e }), e);
  }
  assert.ok(!pruefeZiel({ endpoint: ziel().endpoint, keys: { p256dh: "x", auth: "y" } }));

  const aufrufe = [];
  let status = 201;
  const kanal = erstelleWebpush({ schluessel: { publicKey: "P", privateKey: "Q" }, kontakt: "mailto:admin@example.org", senden: async (z, body, opt) => { aufrufe.push({ z, body, opt }); if (status !== 201) throw Object.assign(new Error("x"), { statusCode: status }); } });
  const n = { id: "1", inhalt: "lernzeit", titel: "T", text: "X", ziel: "heute", adresse: "https://p.example.org/lernen#heute", ablauf: Date.now() + 3600_000 };
  assert.equal(await kanal.senden(ziel(), n), "ok");
  const body = JSON.parse(aufrufe[0].body);
  assert.deepEqual(body, { web_push: 8030, notification: { title: "T", body: "X", navigate: "https://p.example.org/lernen#heute", tag: "lernzeit" }, id: "1", ziel: "heute" });
  assert.equal(aufrufe[0].opt.topic, "lernzeit");
  assert.equal(aufrufe[0].opt.urgency, "normal");
  assert.equal(aufrufe[0].opt.timeout, 10_000);
  assert.ok(aufrufe[0].opt.TTL > 3500 && aufrufe[0].opt.TTL <= 3600);
  assert.ok(Buffer.byteLength(aufrufe[0].body) < 3000);
  for (const [s, r] of [[410, "weg"], [404, "weg"], [429, "spaeter"], [503, "spaeter"], [undefined, "spaeter"], [403, "fehler"], [400, "fehler"]]) {
    status = s;
    assert.equal(await kanal.senden(ziel(), n), r, String(s));
  }
});

test("Mitteilungen: Absender aus OEFFENTLICHE_URL oder PUSH_KONTAKT, sonst aus", () => {
  assert.equal(kontaktAus({ oeffentlicheUrl: "https://planer.example.org/x" }), "https://planer.example.org");
  assert.equal(kontaktAus({ oeffentlicheUrl: "http://planer.example.org", kontakt: "mailto:a@example.org" }), "mailto:a@example.org");
  assert.equal(kontaktAus({ oeffentlicheUrl: "https://localhost:3001" }), "");
  assert.equal(kontaktAus({ kontakt: "a@example.org" }), "");
  assert.equal(kontaktAus({}), "");
});

// Über den ganzen Server: Schnittstelle, fremde Geräte, Abmelden, Konto löschen, Sicherung
const server = async (mitteilungen = {}) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "mitt-srv-"));
  const srv = await starteServer({ port: 0, dataDir, host: "127.0.0.1", lernen: { adminName: "Momo", adminPasswort: "geheim-123", mitteilungen } });
  const req = async (p, { token, body, method = body ? "POST" : "GET" } = {}) => {
    const r = await fetch(`http://127.0.0.1:${srv.port}${p}`, { method, body: body ? JSON.stringify(body) : undefined, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) } });
    return { status: r.status, body: await r.json().catch(() => null) };
  };
  const anmelden = async (name, passwort) => (await req("/api/lernen/anmelden", { body: { name, passwort } })).body.token;
  return { req, anmelden, dataDir, ende: () => srv.stop() };
};

test("Mitteilungen: Schnittstelle, fremde Ziele und fremde Geräte, Abmelden, Konto löschen, Sicherung", async () => {
  const kanal = fakeKanal();
  const s = await server({ kanaele: { webpush: kanal }, push: { schluessel: "OEFFENTLICH" }, takt: false });
  try {
    const admin = await s.anmelden("Momo", "geheim-123");
    const lea = (await s.req("/api/lernen/konten", { token: admin, body: { name: "Lea", passwort: "lernen-123" } })).body;
    const tLea = await s.anmelden("Lea", "lernen-123");
    assert.equal((await s.req("/api/lernen/mitteilungen")).status, 401);
    const g0 = await s.req("/api/lernen/mitteilungen", { token: tLea });
    assert.equal(g0.body.an, true);
    assert.equal(g0.body.schluessel, "OEFFENTLICH");
    assert.deepEqual(g0.body.inhalte.map((e) => e.id), ["lernzeit", "serie-gefahr", "pruefung", "freunde-gelernt", "ko-frist", "spiel-dran", "spiel-neu", "freund-anfrage"]);

    const melde = (token, z = ziel(), extra = {}) => s.req("/api/lernen/mitteilungen/geraete", { token, body: { kanal: "webpush", ziel: z, name: "iPhone", zeitzone: TZ, adresse: "https://planer.example.org/lernen", ...extra } });
    assert.equal((await melde(tLea, { ...ziel(), endpoint: "https://evil.example.org/push" })).status, 400, "fremdes Ziel");
    assert.equal((await melde(tLea, ziel(), { zeitzone: "Mond/Krater" })).status, 400);
    assert.equal((await melde(tLea, ziel(), { kanal: "sms" })).status, 400);
    const g1 = await melde(tLea);
    assert.equal(g1.status, 200);
    assert.equal((await melde(tLea)).body.id, g1.body.id, "gleiche Zieladresse: dasselbe Gerät");
    const liste = (await s.req("/api/lernen/mitteilungen", { token: tLea })).body.geraete;
    assert.equal(liste.length, 1);
    assert.equal(JSON.stringify(liste).includes("push.apple"), false, "Zieladresse bleibt auf dem Server");

    // Höchstens 10 Geräte
    for (let i = 2; i <= 12; i++) await melde(tLea, ziel(i));
    assert.equal((await s.req("/api/lernen/mitteilungen", { token: tLea })).body.geraete.length, 10);

    // Fremde Geräte lassen sich nicht löschen
    const gL = (await melde(tLea, ziel(50))).body.id;
    assert.equal((await s.req(`/api/lernen/mitteilungen/geraete/${gL}`, { token: admin, method: "DELETE" })).status, 404);
    // Dieselbe Zieladresse unter einem anderen Konto: das letzte gewinnt
    await melde(admin, ziel(50));
    assert.ok(!(await s.req("/api/lernen/mitteilungen", { token: tLea })).body.geraete.some((g) => g.id === gL));
    assert.equal((await s.req("/api/lernen/mitteilungen", { token: admin })).body.geraete.length, 1);

    // Test: nur eigenes Gerät, höchstens 5 in 10 Minuten
    const gA = (await s.req("/api/lernen/mitteilungen", { token: admin })).body.geraete[0].id;
    assert.equal((await s.req("/api/lernen/mitteilungen/test", { token: admin, body: { geraet: gL } })).status, 404);
    for (let i = 0; i < 5; i++) assert.deepEqual((await s.req("/api/lernen/mitteilungen/test", { token: admin, body: { geraet: gA } })).body, { ok: true, ergebnis: "ok" });
    assert.equal((await s.req("/api/lernen/mitteilungen/test", { token: admin, body: { geraet: gA } })).status, 429);
    assert.equal(kanal.gesendet.at(-1).n.inhalt, "test");
    assert.equal(kanal.gesendet.at(-1).n.ziel, "einstellungen/mitteilungen");

    // Sicherung: weder Geräte noch Schlüssel
    const sich = JSON.stringify((await s.req("/api/lernen/sicherung", { token: admin })).body);
    assert.ok(sich.includes("Lea"));
    for (const x of ["push.apple", "p256dh", "geraete", "privateKey"]) assert.ok(!sich.includes(x), x);

    // Abmelden mit Gerätenummer entfernt das Gerät
    assert.equal((await s.req("/api/lernen/abmelden", { token: admin, body: { geraet: gA } })).status, 200);
    const tAdmin = await s.anmelden("Momo", "geheim-123");
    assert.equal((await s.req("/api/lernen/mitteilungen", { token: tAdmin })).body.geraete.length, 0);
    // Abmelden ohne Inhalt geht weiter
    const t2 = await s.anmelden("Momo", "geheim-123");
    assert.equal((await s.req("/api/lernen/abmelden", { token: t2, method: "POST" })).status, 200);

    // Neues Passwort vom Admin und Löschen des Kontos entfernen die Geräte
    assert.ok((await s.req("/api/lernen/mitteilungen", { token: tLea })).body.geraete.length > 0);
    await s.req(`/api/lernen/konten/${lea.id}`, { token: tAdmin, method: "PUT", body: { passwort: "neu-neu-123" } });
    const tLea2 = await s.anmelden("Lea", "neu-neu-123");
    assert.equal((await s.req("/api/lernen/mitteilungen", { token: tLea2 })).body.geraete.length, 0);
    await melde(tLea2, ziel(70));
    assert.equal((await s.req(`/api/lernen/konten/${lea.id}`, { token: tAdmin, method: "DELETE" })).status, 200);
    const datei = JSON.parse(fs.readFileSync(path.join(s.dataDir, "lernen", "mitteilungen.json"), "utf8"));
    assert.equal(datei.geraete[lea.id], undefined);
  } finally { await s.ende(); }
});

test("Mitteilungen: ohne Absender aus, Server läuft, App bekommt den Grund", async () => {
  const s = await server({});
  try {
    const t = await s.anmelden("Momo", "geheim-123");
    const g = (await s.req("/api/lernen/mitteilungen", { token: t })).body;
    assert.equal(g.an, false);
    assert.match(g.grund, /OEFFENTLICHE_URL/);
    const r = await s.req("/api/lernen/mitteilungen/geraete", { token: t, body: { kanal: "webpush", ziel: ziel(), zeitzone: TZ, adresse: "https://x.example.org" } });
    assert.equal(r.status, 503);
    assert.ok(!fs.existsSync(path.join(s.dataDir, "lernen", "push-schluessel.json")));
    assert.equal((await s.req("/health")).body.dienste.pruefungsplaner.mitteilungen, false);
  } finally { await s.ende(); }
});

test("Mitteilungen: mit Absender ein Schlüsselpaar, das beim Neustart bleibt", async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "mitt-key-"));
  const opts = { port: 0, dataDir, host: "127.0.0.1", lernen: { adminName: "Momo", adminPasswort: "geheim-123", mitteilungen: { push: { kontakt: "mailto:admin@example.org" }, takt: false } } };
  let srv = await starteServer(opts);
  const holen = async () => {
    const t = (await (await fetch(`http://127.0.0.1:${srv.port}/api/lernen/anmelden`, { method: "POST", body: JSON.stringify({ name: "Momo", passwort: "geheim-123" }) })).json()).token;
    return (await (await fetch(`http://127.0.0.1:${srv.port}/api/lernen/mitteilungen`, { headers: { Authorization: `Bearer ${t}` } })).json());
  };
  try {
    const a = await holen();
    assert.equal(a.an, true);
    assert.match(a.schluessel, /^[A-Za-z0-9_-]{80,90}$/);
    await srv.stop();
    srv = await starteServer(opts);
    assert.equal((await holen()).schluessel, a.schluessel);
    assert.equal((fs.statSync(path.join(dataDir, "lernen", "push-schluessel.json")).mode & 0o777), 0o600);
  } finally { await srv.stop(); }
});
