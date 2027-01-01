// Live-Quiz: Alle spielen gleichzeitig mit einem Code. Läuft nur im Speicher, nach einem Neustart des Servers ist es weg.
// Die App fragt jede Sekunde nach dem Stand. Der Ablauf hängt nur an der Uhr des Servers, niemand muss weiterschalten.
import crypto from "node:crypto";

// fragen: Vorgabe, einstellbar von min bis max
export const LIVE = { fragen: 10, minFragen: 5, maxFragen: 50, sek: 20, bereit: 3, loesung: 7, max: 40, weg: 8, stunden: 2 };
const fehler = (status, text) => Object.assign(new Error(text), { status });

// So viele Fragen sind gewünscht. Ohne Angabe (App vor 0.25.0) bleibt es bei der Vorgabe.
const anzahlAus = (n) => (Number.isInteger(n) ? Math.min(LIVE.maxFragen, Math.max(LIVE.minFragen, n)) : LIVE.fragen);

// Welche Berufe mitspielen, steht erst beim Start fest. Dann zieht der Server die Fragen: aus dem einen Beruf
// oder, wenn verschiedene zusammen spielen, nur aus gemeinsamer Technik. Ein Quiz zu einem Lernfeld bleibt bei dessen Beruf (nurBeruf).
export const erstelleLive = ({ uhr, fragenZiehen, name, beruf = () => "vt", nurBeruf = () => null, fertig = () => {} }) => {
  const quiz = new Map();
  const ms = () => uhr().getTime();

  const aufraeumen = () => { for (const [c, q] of quiz) if (ms() - q.erstellt > LIVE.stunden * 3600_000) quiz.delete(c); };
  const finde = (code) => {
    aufraeumen();
    const q = quiz.get(String(code || ""));
    if (!q) throw fehler(404, "Diesen Code gibt es nicht. Vielleicht ist das Quiz schon vorbei.");
    return q;
  };
  const frageStarten = (q, nr, ab) => { q.nr = nr; q.phase = "frage"; q.ab = ab + LIVE.bereit * 1000; q.bis = q.ab + LIVE.sek * 1000; };
  const aufloesen = (q, wann) => { q.phase = "loesung"; q.bis = wann + LIVE.loesung * 1000; };

  // Weiterschalten, falls die Zeit um ist oder alle geantwortet haben, die noch dabei sind
  const weiter = (q) => {
    for (let i = 0; i <= 2 * LIVE.maxFragen; i++) {
      if (q.phase === "frage") {
        const da = [...q.spieler.values()].filter((s) => ms() - s.zuletzt < LIVE.weg * 1000);
        if (ms() >= q.bis) aufloesen(q, q.bis);
        else if (ms() >= q.ab && da.length && da.every((s) => s.antworten[q.nr])) { aufloesen(q, ms()); return; }
        else return;
      } else if (q.phase === "loesung" && ms() >= q.bis) {
        if (q.nr + 1 < q.fragen.length) frageStarten(q, q.nr + 1, q.bis);
        else { q.phase = "ende"; fertig(rang(q)); return; }
      } else return;
    }
  };
  // Während einer Frage zählt die laufende Antwort noch nicht mit, sonst verrät der Punktestand sie
  const rang = (q) => [...q.spieler.entries()].map(([id, s]) => {
    const l = q.phase === "frage" ? s.antworten.slice(0, q.nr) : s.antworten;
    return { id, name: name(id), punkte: l.reduce((n, a) => n + ((a && a.punkte) || 0), 0), richtig: l.filter((a) => a && a.ok).length };
  }).sort((x, y) => y.punkte - x.punkte || x.name.localeCompare(y.name, "de"));

  const berufeIn = (q) => [...new Set([...q.spieler.keys()].map(beruf))];
  // Im Warteraum zieht jede Änderung an den Berufen neu, damit dort steht, wie viele Fragen es wirklich werden
  const ziehen = (q) => { q.fragen = fragenZiehen(q.anzahl, q.lf, q.spieler.size ? berufeIn(q) : [beruf(q.chef)]); };
  const ansicht = (q, k) => {
    const ich = q.spieler.get(k);
    const f = q.fragen[q.nr];
    const meine = ich && ich.antworten[q.nr];
    return {
      code: q.code, phase: q.phase, jetzt: ms(), ab: q.ab, bis: q.bis, nr: q.nr, von: q.fragen.length, anzahl: q.anzahl, sek: LIVE.sek, lf: q.lf, chef: q.chef === k, ...((q.phase === "warten" ? berufeIn(q).length > 1 : q.gemischt) ? { gemischt: true } : {}),
      spieler: rang(q).map(({ id, ...s }) => ({ ...s, ich: id === k, geantwortet: !!q.spieler.get(id).antworten[q.nr] })),
      ...(["frage", "loesung"].includes(q.phase) ? { frage: { id: f.id, lf: f.lf, topic: f.topic, q: f.q, optionen: f.optionen, ...(q.phase === "loesung" ? { a: f.a } : {}) } } : {}),
      ...(meine ? { antwort: q.phase === "loesung" ? meine : { a: meine.a } } : {}),
      ...(q.phase === "ende" && ich ? { fehler: q.fragen.filter((_, i) => ich.antworten[i] && !ich.antworten[i].ok).map((x) => x.id) } : {}),
    };
  };

  const erstellen = (k, { lf, anzahl } = {}) => {
    aufraeumen();
    for (const [c, q] of quiz) if (q.chef === k && q.phase === "warten") quiz.delete(c);
    let code;
    do code = String(crypto.randomInt(10000, 100000)); while (quiz.has(code));
    const q = { code, chef: k, lf: lf || null, erstellt: ms(), anzahl: anzahlAus(anzahl), fragen: [], phase: "warten", nr: -1, ab: 0, bis: 0, spieler: new Map() };
    ziehen(q);
    if (q.fragen.length < 3) throw fehler(409, "Dazu gibt es zu wenige Fragen");
    quiz.set(code, q);
    return beitreten(code, k);
  };
  const beitreten = (code, k) => {
    const q = finde(code);
    weiter(q);
    if (!q.spieler.has(k)) {
      const nur = nurBeruf(q.lf);
      if (nur && beruf(k) !== nur) throw fehler(409, "Dieses Quiz geht um ein Lernfeld aus einem anderen Beruf. Mit „Alle Themen“ könnt ihr zusammen spielen.");
      if (q.phase !== "warten") throw fehler(409, "Das Quiz läuft schon");
      if (q.spieler.size >= LIVE.max) throw fehler(409, `Höchstens ${LIVE.max} Personen`);
      q.spieler.set(k, { antworten: [], zuletzt: ms() });
      ziehen(q);
    }
    return stand(code, k);
  };
  const mit = (code, k) => {
    const q = finde(code);
    const s = q.spieler.get(k);
    if (!s) throw fehler(403, "Du bist in diesem Quiz nicht dabei");
    s.zuletzt = ms();
    weiter(q);
    return [q, s];
  };
  const stand = (code, k) => ansicht(mit(code, k)[0], k);
  const starten = (code, k) => {
    const [q] = mit(code, k);
    if (q.chef !== k) throw fehler(403, "Nur wer das Quiz erstellt hat, startet es");
    if (q.phase !== "warten") return ansicht(q, k);
    if (q.spieler.size < 2) throw fehler(409, "Es braucht mindestens zwei Personen");
    ziehen(q);
    if (q.fragen.length < 3) throw fehler(409, "Dazu gibt es zu wenige Fragen");
    q.gemischt = berufeIn(q).length > 1;
    frageStarten(q, 0, ms());
    return ansicht(q, k);
  };
  // Schnelle Antworten zählen mehr: 1000 bis 500 Punkte
  const antworten = (code, k, b = {}) => {
    const [q, s] = mit(code, k);
    if (q.phase !== "frage" || b.nr !== q.nr || s.antworten[q.nr] || ms() < q.ab) return ansicht(q, k);
    const f = q.fragen[q.nr];
    const ok = b.antwort === f.a;
    const punkte = ok ? Math.round(1000 - 500 * Math.min(1, (ms() - q.ab) / (LIVE.sek * 1000))) : 0;
    s.antworten[q.nr] = { a: String(b.antwort ?? "").slice(0, 300), ok, punkte };
    weiter(q);
    return ansicht(q, k);
  };
  const verlassen = (code, k) => {
    const q = finde(code);
    q.spieler.delete(k);
    if (!q.spieler.size) { quiz.delete(q.code); return { ok: true }; }
    if (q.chef === k) q.chef = q.spieler.keys().next().value;
    if (q.phase === "warten") ziehen(q);
    return { ok: true };
  };
  const kontoEntfernen = (k) => { for (const q of [...quiz.values()]) if (q.spieler.has(k)) verlassen(q.code, k); };
  return { erstellen, beitreten, stand, starten, antworten, verlassen, kontoEntfernen };
};
