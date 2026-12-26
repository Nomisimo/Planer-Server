// Inhalte der Mitteilungen. Nur Daten: Ein neuer Inhalt ist ein neuer Eintrag hier, mehr nicht.
// Anleitung und alle Felder: README, Abschnitt „Mitteilungen: neuen Inhalt ergänzen“.
//
//   id            a-z, 0-9, Bindestrich, höchstens 32 Zeichen, nie ändern (hängt an den Einstellungen der Leute)
//   titel         Name des Schalters in den Einstellungen
//   info          Zeile unter dem Schalter
//   zeit          "HH:MM" Ortszeit der Person, oder ereignis: true (ausgelöst im Server mit mitteilungen.ausloesen)
//   zeitWaehlbar  Person darf die Uhrzeit ändern
//   wenn          Bedingung, siehe fakten.js
//   texte         einer davon, reihum. {wert} und {wert|Einzahl|Mehrzahl} als Platzhalter
//   antje         optional, im Antje-Modus statt texte
//   ziel          Seite der App, die beim Antippen aufgeht
//   gueltigMinuten  danach nicht mehr zustellen (Vorgabe 120)
//   wichtig       zählt nicht zum Tageslimit
//   nachPruefung  kommt auch nach dem Prüfungstag
//   schalter      false: kein Schalter in den Einstellungen (nur für interne Inhalte wie den Test)
export const INHALTE = [
  {
    id: "lernzeit",
    titel: "Lernzeit",
    info: "Erinnert dich, wenn du heute noch nicht gelernt hast",
    zeit: "17:00",
    zeitWaehlbar: true,
    wenn: { zielGeschafft: false, tageOhneLernen: { bis: 7 } },
    texte: [
      { titel: "Zeit für deine Runde", text: "{minuten} Minuten reichen." },
      { titel: "Kurze Runde?", text: "Ein paar Aufgaben, und dein Tag zählt." },
      { titel: "Lust auf eine Runde?", text: "Schon {minuten} Minuten bringen dich weiter." },
    ],
    antje: [{ titel: "Moin {name}", text: "Ich hab {minuten} Minuten für uns eingeplant. Kommst du?" }],
    ziel: "heute",
    gueltigMinuten: 180,
  },
  {
    id: "serie-gefahr",
    titel: "Serie in Gefahr",
    info: "Abends, wenn das Tagesziel noch fehlt",
    zeit: "20:00",
    zeitWaehlbar: true,
    wenn: { zielGeschafft: false, serie: { ab: 2 }, schutz: 0 },
    texte: [
      { titel: "Deine Serie wackelt", text: "{serie} Tage am Stück. Eine kurze Runde rettet sie." },
      { titel: "{serie} Tage in Folge", text: "Hol dir heute noch dein Tagesziel." },
    ],
    antje: [{ titel: "Moin {name}", text: "{serie} Tage in Folge. Die lassen wir heute nicht sausen." }],
    ziel: "heute",
    gueltigMinuten: 120,
    wichtig: true,
  },
  {
    id: "pruefung",
    titel: "Prüfung steht an",
    info: "30, 14, 7, 3 und 1 Tag vorher",
    zeit: "09:00",
    wenn: { tageBisPruefung: { in: [30, 14, 7, 3, 1] } },
    texte: [
      { titel: "Prüfung in {tageBisPruefung|Tag|Tagen}", text: "Noch {tageBisPruefung|Tag|Tage} bis zur Prüfung." },
      { titel: "Noch {tageBisPruefung|Tag|Tage}", text: "Schau, welche Themen noch wackeln." },
    ],
    antje: [{ titel: "Noch {tageBisPruefung|Tag|Tage}", text: "Wir schaffen das. Schau mal, was noch wackelt." }],
    ziel: "lernfelder",
    gueltigMinuten: 240,
  },
  {
    id: "test",
    titel: "Testmitteilung",
    ereignis: true,
    schalter: false,
    wenn: {},
    texte: [{ titel: "Mitteilungen sind an", text: "So sehen Mitteilungen vom Prüfungsplaner aus." }],
    ziel: "einstellungen/mitteilungen",
    gueltigMinuten: 10,
  },
];
