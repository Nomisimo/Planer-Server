// Berufe im Prüfungsplaner. Ohne Seiteneffekte.
//
// Eine Aufgabe gehört über ihr Lernfeld zu einem Beruf: „but3“ oder „butwiso“ → Mediengestalter/in Bild und Ton,
// alles andere („lf4“, „wiso“) → Fachkraft für Veranstaltungstechnik. Die Lernfelder selbst kennt nur die App.
// Welchen Beruf eine Person lernt, steht in ihren Einstellungen (settings.beruf). Ohne Angabe ist es „vt“.
export const BERUFE = ["vt", "but"];

export const berufVonLf = (lf) => BERUFE.slice(1).find((b) => String(lf || "").startsWith(b)) || "vt";
export const berufVon = (lernstand) => {
  const b = lernstand && lernstand.settings && lernstand.settings.beruf;
  return BERUFE.includes(b) ? b : "vt";
};
// Aufgaben der Bank für einen Beruf, gleiche Form { id: aufgabe }
export const bankFuer = (bank, beruf) => Object.fromEntries(Object.entries(bank || {}).filter(([, a]) => a && berufVonLf(a.lf) === beruf));

// Jeder Beruf hat eigene Kurs-Links: „moodle“ (vt, wie bisher) und „moodle-but“
export const moodleInhalt = (beruf) => (beruf === "vt" ? "moodle" : `moodle-${beruf}`);
export const MOODLE_INHALTE = BERUFE.map(moodleInhalt);
export const istMoodle = (name) => MOODLE_INHALTE.includes(name);
