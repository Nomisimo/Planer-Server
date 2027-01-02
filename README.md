# Planer-Server

Gemeinsamer Echtzeit-Server für **Netzwerkplaner** und **Stromplaner**. Jede App hat eigene Sitzungen; mehrere Personen bearbeiten denselben Plan gleichzeitig.

Grundlage: Variante B aus der Analyse „Multi-Session-Server“. Der Server hält den Stand jeder Sitzung und eine fortlaufende Versionsnummer (`seq`). Clients schicken kleine Operationen (Feld setzen, Element einfügen/entfernen …), der Server wendet sie in seiner Reihenfolge an und verteilt sie. Bei gleichzeitigen Änderungen am selben Feld gewinnt die letzte, die überschriebene Person bekommt einen Hinweis. Für den Netzwerkplaner führt der Server zusätzlich **Absichten** aus (Gerät anlegen, verbinden, IP vergeben, löschen) und lehnt Änderungen ab, die harte Regeln verletzen (Port doppelt belegt, Verbindung auf gelöschtes Gerät, fehlendes VLAN).

## Starten mit Docker

```bash
git submodule update --init      # Netzwerkplaner-Code für Absichten und Prüfungen
docker compose up -d --build
```

**Neue Server-Version einspielen** (im Ordner mit dem Repo, `./data` bleibt):

```bash
git pull && git submodule update --init && docker compose up -d --build
```

Der Server lauscht auf Port **3001** (wie der bisherige Stromplaner-Sync-Server), Daten liegen in `./data`.

**Rechte auf `./data`:** Der Container startet kurz als root, setzt den Besitzer von `/data` auf den Benutzer `node` (UID 1000) und startet den Server dann ohne Root-Rechte. Legt Docker `./data` beim ersten Start selbst an (dann gehört der Ordner root), klappt das also ohne Handarbeit. Wo der Container den Besitzer nicht ändern darf (z. B. NFS mit `root_squash`) oder wer den Container mit eigenem `user:` startet, legt den Ordner vorher selbst an:

```bash
mkdir -p data && sudo chown 1000:1000 data
```

Fehlen die Rechte trotzdem, beendet sich der Server mit der Meldung „Keine Schreibrechte auf /data …“ und nennt den passenden `chown`-Befehl.

| Variable | Standard | Zweck |
|---|---|---|
| `PORT` | 3001 | Port für HTTP und WebSocket |
| `DATA_DIR` | `/data` | Sitzungen, Snapshots, Sicherungen, Stromplaner-Pläne |
| `LEER_BEENDBAR_STUNDEN` | 72 | So lange ohne Teilnehmer, dann lässt sich eine Sitzung in der App von außen beenden (ohne Beitritt) |
| `AUTH_TOKEN` | leer | Wenn gesetzt, gilt er für alle Anfragen (`Authorization: Bearer …`) und im WebSocket-`hello` |

| `LERN_ADMIN_NAME`, `LERN_ADMIN_PASSWORT` | leer | Prüfungsplaner: legt beim Start den ersten Admin an, solange es noch kein Konto gibt |
| `MOODLE_URL` | leer | Prüfungsplaner: Adresse der Moodle, z. B. `https://moodle.schule.de`. Ohne Angabe nimmt der Server sie aus den Kurs-Links oder den Quellen der Aufgaben |

Ohne TLS gedacht für das eigene LAN. Aus dem Internet erreichbar nur hinter einem Reverse-Proxy mit HTTPS (dann `wss://`).

## Schnittstellen

| Weg | Zweck |
|---|---|
| `GET /health` | Lebenszeichen, Server-Version, Protokollversion, Apps mit Sitzungen (`apps`), weitere Dienste wie den Prüfungsplaner (`dienste`, mit `app`: Web-App hochgeladen ja/nein, `mitteilungen`: Push an ja/nein) |
| `GET /api/sessions?app=netzwerkplaner` | Sitzungen einer App |
| `POST /api/sessions` | `{ app, name, code?, appVersion, doc }` legt eine Sitzung an |
| `GET /api/sessions/:id/doc` | aktueller Stand (Header `X-Session-Code`) |
| `GET /api/sessions/:id/verlauf` | Verlauf aller Nutzer (Header `X-Session-Code`) |
| `DELETE /api/sessions/:id` | Sitzung von außen beenden, nur nach `LEER_BEENDBAR_STUNDEN` ohne Teilnehmer (Header `X-Session-Code`) |
| `WS /ws` | Echtzeit-Protokoll, siehe [docs/STROMPLANER.md](docs/STROMPLANER.md#5-websocket-protokoll) und `src/hub.js` |
| `GET/PUT/DELETE /api/plans[/:id]` | bisheriger Stromplaner-Sync, unverändert kompatibel |

## Prüfungsplaner (Lern-App)

Der Server hält für den [Prüfungsplaner](https://github.com/Nomisimo/Klausurplaner-) die Konten, alle Aufgaben und den Lernstand jeder Person. Web-App (Handy, Browser) und PC-App (Electron) melden sich mit Name und Passwort an und sehen dieselben Daten. Code: `src/lernen.js`.

- **Konten** legt nur ein Admin an (in der App unter „Verwaltung“). Den ersten Admin legt der Server aus `LERN_ADMIN_NAME`/`LERN_ADMIN_PASSWORT` an. Passwörter liegen mit scrypt gehasht, Tokens nur als SHA-256. Nach 10 Fehlversuchen ist eine IP 15 Minuten gesperrt.
- **Super-Admins** (`src/nutzung.js`) sind Admins mit dem Zusatz `super: true` in `konten.json`. Nur sie sehen Statistik und Geräte aller Konten und die Auswertung der ganzen App, ziehen oder prüfen Sicherungen, laden eine eigene Web-App hoch, ernennen Super-Admins und ändern deren Konten. Gibt es noch keinen, werden beim Start alle Admins Super-Admin. Der letzte bleibt es.
- **Auswertung**: Summen aus den Lernständen, ohne Namen und erst ab drei Personen je Zeitraum, Tag und Lernfeld. Wer Super-Admin ist, sieht einzelne Konten ohnehin unter `/nutzer`; die Grenze schützt, wenn man die Auswertung anderen zeigt. Gelöschte Konten fallen auch aus der Auswertung. `nutzung.json` zählt 90 Tage lang, welche Aufgaben durch Antworten neu gewichtet wurden, ohne Konto.
- **Geräte**: Je Anmeldung merkt sich `tokens.json` Name, App-Version, Art und letzten Zugriff (auf zehn Minuten genau).
- **Aufgaben** liegen zentral in `DATA_DIR/lernen/aufgaben.json`. Neue Aufgaben kommen als Import-Datei im Format aus [`docs/AUFGABEN-FORMAT.md`](https://github.com/Nomisimo/Klausurplaner-/blob/main/docs/AUFGABEN-FORMAT.md) des Klausurplaners; Admins laden sie in der App hoch. Autor und Agent stehen an jeder Aufgabe; jede Person wählt in der App, wessen Aufgaben sie nutzt. Ändern dürfen nur Admins.
- **Meldungen-Pool und Freigabe** (`src/lernen-pool.js`): Jede Änderung an Aufgaben, Lexikon und Moodle-Links wird erst eingereicht (Antwort `202` mit dem Pool-Eintrag) und gilt, sobald ein Admin sie freigibt, auch bei Änderungen von Admins. Alle anderen melden Fehler, gern mit Korrekturvorschlag. Offene Einträge liegen in `meldungen.json`, der Inhalt von Import-Dateien in `pool/<id>.json`.
- **Verlauf** in `verlauf.jsonl`: eine Zeile je freigegebener Änderung mit altem und neuem Wert, wer sie eingereicht und wer sie freigegeben hat.
- **Korrektur**: Die Version der Aufgabe steigt und sie kommt ins Korrektur-Log; die Apps setzen den Lernstand dieser Aufgabe auf 0 und zeigen einen kurzen Hinweis. Wird eine Datei neu hochgeladen, gelten geänderte Aufgaben ebenfalls als korrigiert. Tippfehler lassen sich ohne Zurücksetzen speichern. Ändern sich nur Grafik (`bild`, `diagram`, `dd`), Quelle, Lexikon-Verweise, Rechenweg oder Niveau, ist das keine Korrektur: alle bekommen die neue Fassung, Version und Lernstand bleiben. Dynamische Aufgaben speichern zusätzlich `variablen`, `berechnet` und `bedingung`.
- **Sterne**: Jede Person kann eine Aufgabe freiwillig mit 1 bis 5 Sternen bewerten. Die Aufgabenliste enthält Durchschnitt und Anzahl; die App nimmt gut bewertete neue Aufgaben zuerst dran.
- **Lernstand** je Konto in `DATA_DIR/lernen/fortschritt/<konto>.json` (Fälligkeiten, eigene Karten, Lektionen, Material, Tage, Einstellungen).
- **Moodle-Konto** (`src/moodle.js`): Freigeschaltete Konten verbinden einmal ihr eigenes Moodle-Konto und öffnen Dateien daraus in der App. Der Server nutzt dafür den App-Zugang von Moodle (`login/token.php`, muss dort eingeschaltet sein), reicht das Passwort nur durch und speichert den Zugangsschlüssel in `moodle-konten.json`, unverschlüsselt und nur für den Server lesbar. Er steht nicht in Sicherungen. Beim Umzug verbindet jede Person ihr Konto neu.
- **Web-App** unter `GET /lernen`. Ein Admin holt neue Versionen in der App unter Profil → Server-Einstellungen → Web-App auf dem Server mit einem Knopf aus dem [neuesten Release](https://github.com/Nomisimo/Klausurplaner-/releases/latest) (`src/app-update.js`). Der Server braucht dafür Zugang zu `api.github.com`, `github.com` und `release-assets.githubusercontent.com`. Er prüft Prüfsumme und Version und ersetzt die alte Fassung erst danach. Ohne Internet: Datei dort hochladen oder die gebaute `pruefungsplaner.html` als `DATA_DIR/lernen/app.html` ablegen.

### Anmeldung über Zitadel (optional)

Statt Name und Passwort können sich alle Konten einer [Zitadel](https://zitadel.com)-Instanz anmelden (OpenID Connect mit PKCE, `src/zitadel.js`). In Zitadel eine App vom Typ *Web*, Authentifizierung *PKCE* (ohne Geheimnis) anlegen, Weiterleitung `<OEFFENTLICHE_URL>/lernen/callback`, und „Benutzerinformationen im ID-Token“ einschalten.

| Variable | Zweck |
|---|---|
| `ZITADEL_ISSUER` | z. B. `https://auth.example.org` |
| `ZITADEL_CLIENT_ID` | Client-ID der App |
| `OEFFENTLICHE_URL` | Adresse des Servers von außen, z. B. `https://planer.example.org` |
| `ZITADEL_ORG` | optional: nur Konten dieser Organisation |
| `ZITADEL_ADMINS` | optional: Zitadel-Nutzer-IDs (Komma), die Admin werden |
| `ZITADEL_TOKEN_TAGE` | Gültigkeit der Anmeldung, Standard 7 (danach neu anmelden; der Knopf reicht, solange die Zitadel-Sitzung läuft) |
| `ZITADEL_KNOPF` | Text des Anmelde-Knopfs |
| `ZITADEL_APP_RUECKWEG` | Rücksprung in die Android-App, Standard `dev.pruefungsplaner://anmeldung` |

Ist das gesetzt, zeigt `/lernen` unter der Anmeldung mit Name und Passwort einen Knopf „Mit Zitadel anmelden“. Von selbst leitet der Server nicht zu Zitadel weiter. Konten, die ein Admin in der App anlegt, gibt es in Zitadel nicht; sie melden sich mit Name und Passwort an. Bei der Anmeldung über Zitadel hängt das Konto an der festen Zitadel-Nummer und wird beim ersten Mal angelegt. Wer über Zitadel kam, kann in der App ein Passwort setzen (ohne altes) und sich damit auch in der PC-App anmelden.

**Android-App:** Sie fragt `GET /lernen/app-info` und zeigt dann den Knopf. Er öffnet `/lernen/anmelden?app=<SHA-256 eines Geheimnisses der App>` im Browser; nach der Anmeldung springt `/lernen/callback` mit einem Einmal-Code zurück in die App (`ZITADEL_APP_RUECKWEG?code=…`), und die App tauscht Code und Geheimnis bei `POST /lernen/app-token` gegen ihr Token. Der Code gilt 2 Minuten und nur einmal; wer den Rücksprung abfängt, kann ohne das Geheimnis nichts damit anfangen. In Zitadel ist dafür nichts einzustellen.

Aus dem Internet nur über HTTPS (Reverse-Proxy), sonst gehen Passwörter im Klartext durchs Netz. `/lernen` und `/api/lernen/*` prüfen statt `AUTH_TOKEN` die eigenen Konten.

| Weg | Zweck |
|---|---|
| `POST /api/lernen/anmelden` | `{ name, passwort }` → `{ token, konto }` |
| `GET /api/lernen/ich`, `POST /api/lernen/abmelden`, `POST /api/lernen/passwort` | eigenes Konto |
| `GET /api/lernen/ich/daten` | Auskunft: alles, was zum eigenen Konto gespeichert ist, ohne Passwort-Hash und Schlüssel. Von anderen steht nur der Name drin |
| `DELETE /api/lernen/ich` | eigenes Konto löschen: `{ passwort }`, bei Konten ohne eigenes Passwort (Zitadel) `{ name }`. Meldungen und Verlauf bleiben ohne Namen. Der letzte Admin und der letzte Super-Admin können sich nicht löschen. `GET /api/lernen/ich` liefert `selbst`, wenn der Server beides kann |
| `GET /api/lernen/stand` | Zähler für Aufgaben und eigenen Lernstand (zum Abfragen auf Änderungen), `spiele`: offene Spiele, Einladungen und Freundschaftsanfragen |
| `GET /api/lernen/aufgaben` | alle Aufgaben mit Version und Sternen, Korrektur-Log, eigene Sterne |
| `POST /api/lernen/aufgaben/:id/bewertung` | `{ sterne: 1..5 }`, `0` nimmt die eigene Bewertung zurück |
| `POST /api/lernen/aufgaben/import` | `{ aufgaben: [...], verbergen: [ids], zeigen: [ids] }` Admin: Datei als ein Paket in den Pool legen. Mit der Freigabe werden die Aufgaben unter `verbergen` für alle verborgen und die unter `zeigen` wieder sichtbar (beides optional) |
| `POST /api/lernen/aufgaben`, `PUT …/:id`, `DELETE …/:id`, `POST …/:id/wiederherstellen` | anlegen, korrigieren (`{ aufgabe, notiz, zuruecksetzen }`), verbergen, wieder zeigen. Admin, landet im Pool. Mit `meldung: <id>` wird ein offener Pool-Eintrag überarbeitet statt neu angelegt |
| `POST /api/lernen/lexikon` | Admin, landet im Pool: `{ eintrag, notiz, meldung? }`. Gleiche id wie ein eingebauter Eintrag ersetzt ihn, `aus: true` blendet ihn aus, `loeschen: true` entfernt die Server-Fassung |
| `POST /api/lernen/kalibrierung` | anonym, nur mit Zustimmung in der App: `{ antworten: [{ aufgabe, q, sek, elo, start }] }`. Der Server rechnet je Aufgabe eine Schwierigkeit (Elo, abklingendes K) und die Zielzeit (Median richtiger Antworten) und liefert sie ab 5 Antworten in `GET /api/lernen/aufgaben` als `schwierigkeit`, `zielzeit`, `antworten` mit. Gespeichert wird nur je Aufgabe in `kalibrierung.json`, nie wer geantwortet hat. Eine inhaltliche Korrektur setzt die Messung zurück. |
| `GET/POST /api/lernen/fortschritt` | eigener Lernstand; POST `{ aenderungen: [{ liste, id, wert\|null }], settings? }` |
| `GET/POST/DELETE /api/lernen/moodle/konto` | eigenes Moodle-Konto: Stand, verbinden (`{ name, passwort }`), trennen. Nur für freigeschaltete Konten |
| `GET /api/lernen/moodle/stellen` | wo Material im Kurs liegt: `{ module: { <modul>: [abschnitt, name] }, kontext: { <kontext>: modul } }`. Fragt Moodle mit dem verbundenen Konto, höchstens einmal am Tag je Kurs |
| `POST /api/lernen/moodle/datei` | `{ url }` einer Moodle-Datei (`…/pluginfile.php/…`) → die Datei. `409` mit `grund: "moodle-verbinden"`, wenn das Konto noch nicht oder nicht mehr verbunden ist |
| `POST /api/lernen/meldungen` | „Stimmt nicht“: `{ aufgabe, text, vorschlag?: { q, a, options, erkl, quelle } }` |
| `GET /api/lernen/meldungen`, `PUT …/:id` | Admins alle, sonst die eigenen mit Ergebnis; Admin: `{ erledigt }` |
| `GET /api/lernen/meldungen/:id` | Admin: mit Inhalt von Import-Dateien, je Aufgabe was sich ändert |
| `POST /api/lernen/meldungen/:id/freigeben` | Admin: `{ trotzdem?, zuruecksetzen?, notiz?, auswahl?: [ids] }`. `409`, wenn sich der Inhalt seit dem Einreichen geändert hat und `trotzdem` fehlt |
| `POST /api/lernen/meldungen/:id/ablehnen` | Admin: `{ grund? }` |
| `GET /api/lernen/verlauf`, `…/aufgabe/:id`, `…/lexikon/:id`, `…/moodle` | Admin: letzte Änderungen (ohne Werte) oder alle zu einem Inhalt mit altem und neuem Wert |
| `GET/POST/PUT/DELETE /api/lernen/konten[/:id]` | Admin: Konten. `{ rolle: "admin", super: true }` macht zum Super-Admin (nur Super-Admins) |
| `GET /api/lernen/nutzer` | Super-Admin: alle Konten mit Statistik (heute, 7 und 30 Tage, gesamt), Sternen, Lerntagen und Geräten |
| `GET /api/lernen/nutzung?zeitraum=heute\|woche\|monat` | Super-Admin: Auswertung ohne Namen, `{ zuWenige: true }` bei weniger als drei Personen |
| `PUT /api/lernen/berufe` | Admin: welche Berufe alle wählen können, `{ offen: ["vt", "but"] }`. `vt` ist immer offen, `GET /api/lernen/ich` liefert die Liste als `berufe`. Jede Person hat ihren Beruf in `settings.beruf`, Aufgaben gehören über ihr Lernfeld (`but1` bis `but11`, `butwiso`) zu einem Beruf |
| `GET /api/lernen/inhalte/:name`, `PUT …` | `nachschlagewerk` lesen alle Angemeldeten, `moodle` und `moodle-but` (Kurs-Links je Beruf) nur Admins und freigeschaltete Konten (`PUT /api/lernen/konten/:id` mit `{ moodle: true }`), `PUT { inhalt }` nur Admins, landet im Pool. Schul-Links bleiben so aus dem öffentlichen App-Repo |
| `PUT /api/lernen/app` | Super-Admin: Web-App hochladen `{ html }` |
| `GET /api/lernen/app/update` | Admin: `{ app, server }`, je `{ installiert, neueste, url, neu }`. GitHub wird höchstens alle 15 Minuten gefragt, mit `?frisch=1` alle 30 Sekunden |
| `POST /api/lernen/app/update` | Admin: neueste Web-App aus dem GitHub-Release einspielen → `{ geaendert, version, vorher }` |
| `GET /api/lernen/sicherung` | Super-Admin: alles vom Prüfungsplaner als eine Datei (Konten mit Passwort-Hashes, Aufgaben, Lernstände, Sterne, Meldungen, Kalibrierung, Moodle-Links, Lexikon). Ohne Anmelde-Tokens und ohne Web-App |
| `POST /api/lernen/sicherung/pruefen` | Super-Admin: Vorab-Check `{ sicherung, zuordnung?, inhalte? }` → Konten der Sicherung mit Vorschlag (gleicher Name → dieses Konto, sonst `"neu"`), Konten hier und was passieren würde. Schreibt nichts |
| `POST /api/lernen/sicherung` | Super-Admin: Sicherung **zusammenführen** `{ sicherung, zuordnung: { <konto-id der Sicherung>: "<konto-id hier>" \| "neu" \| { passwort } \| "aus" }, inhalte }`. Konten, Passwörter und Anmeldungen hier bleiben; neue Konten behalten ihr Passwort oder bekommen mit `{ passwort }` ein Start-Passwort. Eine Teil-Sicherung von einem älteren Server (Konten ohne Hash) braucht für jedes neue Konto ein Start-Passwort. Aufgaben: neue kommen dazu, vorhandene nur bei höherer Version. Lernstand: je Aufgabe gilt die zuletzt geübte Fassung, Tageszähler das Maximum, eigene Karten kommen dazu. Moodle-Links und Lexikon nur, wenn hier noch keine sind oder `inhalte: true`. Der alte Stand bleibt in `DATA_DIR/lernen/vor-import/<zeit>/`. Bis 200 MB, ein Reverse-Proxy davor braucht ein passendes Limit (nginx `client_max_body_size`) |

### Freunde, Scoreboard und Spiele

Code: `src/freunde/`. Alle Fragen zieht der Server aus den freigegebenen Aufgaben, bei Spielen im selben Beruf bekommen alle dieselben. Tag und Woche gelten für alle in `Europe/Berlin`.

- Spielen verschiedene Berufe zusammen: Im Blitzduell, in der K.-o.-Runde und im Live-Quiz bekommen alle dieselben Fragen, nur aus Technik, die alle lernen (Ton, Licht, Kamera und Video, Netzwerk, Elektrotechnik, Liste `GEMEINSAM` in `src/freunde/aufgaben.js`). Bei Letzter im Rennen, Stimmt das? und Karriereleiter kommen die Fragen aus dem eigenen Beruf, für alle gleich schwer. Im Brettspiel bekommt jede Person Fragen aus dem eigenen Beruf. Die Tages-Challenge hat jeder Beruf für sich.
- `DATA_DIR/lernen/freunde.json`: Freundschaften, Anfragen, Zustimmungen (`global`, `suchbar`, `zeigen`) und gewonnene Spiele. Steht in der Sicherung.
- `DATA_DIR/lernen/spiele.json`: laufende Spiele, K.-o.-Runden und die Tages-Challenge. Beendete Spiele verschwinden nach 14 Tagen. Nicht in der Sicherung. Das Live-Quiz liegt nur im Speicher.
- `DATA_DIR/lernen/gespielt.json`: wann eine Person welche Frage zuletzt in einem Spiel hatte, höchstens 1500 je Person. Neue Spiele nehmen zuerst Fragen, die noch niemand in der Gruppe hatte, danach die am längsten vergangenen. Nicht in der Sicherung.
- Zur Auswahl stehen kurze Auswahlfragen, auch mit kurzer Ausgangslage, und Verbinden-Aufgaben: Aus jedem Paar wird eine Frage, die falschen Antworten sind die anderen rechten Seiten derselben Aufgabe (`spielbar` in `src/freunde/aufgaben.js`).
- Freunde sehen Name, Outfit, Serie, Wochenpunkte, Tagesziel und Spielergebnisse. Sonst verlässt nichts aus dem Lernstand das Konto.

| Weg | Zweck |
|---|---|
| `GET /api/lernen/freunde` | `{ ich, freunde, anfragen: { rein, raus }, einstellungen, gemischt, brett, waben }`. `brett: true`: Dieser Server kann das Brettspiel gegen Freunde. `waben: true`: Dieser Server kann die Wortwabe gegen Freunde. `gemischt: true`: Dieser Server kann Spiele zwischen Berufen |
| `GET …/freunde/suche?q=` | Namen ab drei Buchstaben, höchstens 10 Treffer, nur wer gefunden werden will |
| `POST …/freunde/anfragen` | `{ konto }`. Hat die Person schon gefragt, sind beide gleich befreundet |
| `POST/DELETE …/freunde/anfragen/:konto` | `{ annehmen }` beantworten, eigene zurückziehen |
| `GET …/freunde/:konto` | Profil einer befreundeten Person: Profilbild (`avatar`), XP, Serie und Lerntage der letzten zehn Wochen (`tage`, nur Tag und Anzahl) |
| `DELETE …/freunde/:konto` | Freundschaft beenden, ohne Mitteilung |
| `PUT …/freunde/einstellungen` | `{ global?, suchbar?, zeigen? }` |
| `GET …/freunde/scoreboard?art=freunde\|global` | Punkte seit Montag, Serie, gewonnene Spiele |
| `GET/POST …/challenge`, `POST …/challenge/wort` | Tages-Challenge und Wort des Tages, je ein Versuch |
| `GET/POST …/spiele` | eigene Spiele, Freunde herausfordern `{ art, gegner: [ids] }` |
| `POST …/spiele/:id/start`, `/thema`, `/antworten`, `/ablehnen` | Fragen holen, Thema wählen (Blitzduell), Antworten abgeben. Wortwabe (`art: "waben"`): `start` liefert `{ wort, sek }`, aus `wort` bestimmt die App die Buchstaben, abgegeben wird `{ punkte, woerter }` |
| `POST …/spiele/:id/wuerfeln` (`{ nr }`), `/antworten` (`{ nr, antwort }`), `/figur` (`{ figur }`) | Brettspiel „Der Weg zur Show“ (`art: "brett"`, 2 bis 6 Personen): würfeln, Frage beantworten, vor dem ersten Wurf die Figur tauschen. `nr` ist die Nummer des Zugs, doppeltes Abschicken zählt einmal. Je Zug 48 Stunden, danach ist die nächste Person dran. Wer zweimal hintereinander fehlt, ist raus |
| `POST …/turniere`, `…/turniere/:id/annehmen`, `/ablehnen`, `/starten` | K.-o.-Runde für 2 bis 8 Personen |
| `GET …/live` | Live-Quiz: wie viele Fragen einstellbar sind und wie viele es je Lernfeld und Thema gibt |
| `POST …/live` (`{ lf?, anzahl? }`, 5 bis 50 Fragen, sonst 10), `GET …/live/:code`, `POST …/live/:code/beitreten`, `/starten`, `/antwort`, `/nochmal`, `/verlassen` | Live-Quiz mit fünfstelligem Code. Zu einem Lernfeld aus einem anderen Beruf kommt beim Beitreten 409 mit `grund: "beruf:<lf>"`, mit `{ trotzdem: true }` geht es. |

### Mitteilungen (Push)

Der Server schickt Erinnerungen an Handy und Browser, zum Beispiel „Zeit für deine Runde“ oder „Deine Serie wackelt“. Jede Person schaltet sie in der App unter Profil → Meine Einstellungen → Mitteilungen ein und wählt, welche sie will. Code: `src/mitteilungen/`. Geht über Web Push: iPhone und iPad ab iOS 16.4 nur mit der App vom Home-Bildschirm, Android und PC im Browser.

| Variable | Zweck |
|---|---|
| `OEFFENTLICHE_URL` | Adresse des Servers von außen, nur `https://`. Die Push-Dienste sehen sie als Absender |
| `PUSH_KONTAKT` | Absender, wenn `OEFFENTLICHE_URL` fehlt: `mailto:admin@example.org` oder eine `https://`-Adresse |

Fehlt beides, bleiben die Mitteilungen aus, der Server läuft normal und die App zeigt den Grund. Beim ersten Start mit Absender legt der Server das Schlüsselpaar `DATA_DIR/lernen/push-schluessel.json` an (nur für den Server lesbar). Geht es verloren, melden sich die Geräte beim nächsten Start der App neu an.

- Gesendet wird in der Zeitzone der Person, höchstens einmal am Tag je Mitteilung, höchstens 2 am Tag (wichtige zählen nicht mit), nie von 22 bis 7 Uhr und nach dem Prüfungstag nicht mehr.
- Nur an Apple, Google, Mozilla und Microsoft (`*.push.apple.com`, `fcm.googleapis.com`, `*.push.services.mozilla.com`, `*.notify.windows.com`), höchstens 10 Geräte je Konto. Antwortet ein Dienst mit 404 oder 410, ist das Gerät weg. Bei 429, 5xx oder ohne Netz kommt nach 1, 5 und 15 Minuten ein neuer Versuch, solange die Mitteilung noch gilt.
- Geräte und gesendete Mitteilungen stehen in `DATA_DIR/lernen/mitteilungen.json` (40 Tage), nicht in der Sicherung. Abmelden, Konto löschen und ein neues Passwort vom Admin entfernen die Geräte.
- Was die Person ausgeschaltet hat und eigene Uhrzeiten stehen im Lernstand unter `settings.mitteilungen` (`{ aus: [ids], an: [ids], zeiten: { lernzeit: "18:30" } }`; `an` nur für Mitteilungen, die ohne Zutun aus sind).
- Mitteilungen zu Ereignissen (Spiele, Anfragen) kommen sofort, höchstens sechs je Art in 24 Stunden, nie in der Ruhezeit.

| Weg | Zweck |
|---|---|
| `GET /api/lernen/mitteilungen` | `{ an, grund?, schluessel, inhalte, geraete }`: öffentlicher Schlüssel, Mitteilungen mit Schalter, eigene Geräte ohne Zieladresse |
| `POST /api/lernen/mitteilungen/geraete` | `{ kanal: "webpush", ziel: <PushSubscription>, name, zeitzone, adresse }` → `{ id, … }`. Gleiche Zieladresse: dasselbe Gerät. Gehörte sie einem anderen Konto, gilt jetzt dieses |
| `DELETE /api/lernen/mitteilungen/geraete/:id` | eigenes Gerät abmelden |
| `POST /api/lernen/mitteilungen/test` | `{ geraet }` schickt eine Testmitteilung, höchstens 5 in 10 Minuten |
| `POST /api/lernen/abmelden` | optional `{ geraet }`: meldet dieses Gerät gleich mit ab |

#### Mitteilungen: neuen Inhalt ergänzen

Ein neuer Inhalt ist ein Eintrag in `src/mitteilungen/inhalte.js`, mehr nicht. Beim Start prüft der Server alle Einträge (`src/mitteilungen/pruefen.js`) und startet nicht mit einem kaputten. Die App zeigt neue Einträge von selbst als Schalter.

```js
{
  id: "wochenstart",                 // a-z, 0-9, Bindestrich, höchstens 32 Zeichen, nie wieder ändern
  titel: "Wochenstart",              // Name des Schalters
  info: "Montags früh",              // Zeile darunter
  zeit: "08:00",                     // Ortszeit, nicht 22 bis 7 Uhr. Oder ereignis: true
  zeitWaehlbar: true,                // optional: Person wählt die Uhrzeit
  wenn: { wochentag: 1, tageBisPruefung: { ab: 1 } },
  texte: [{ titel: "Neue Woche", text: "Noch {tageBisPruefung|Tag|Tage} bis zur Prüfung." }],
  antje: [{ titel: "Moin {name}", text: "…" }],   // optional, im Antje-Modus
  ziel: "lernfelder",                // Seite der App beim Antippen
  gueltigMinuten: 120,               // optional, danach nicht mehr zustellen
  wichtig: false,                    // optional: zählt nicht zum Tageslimit
  nachPruefung: false,               // optional: auch nach dem Prüfungstag
}
```

Bedingungen in `wenn`: fester Wert, Bereich `{ ab, bis }` oder Auswahl `{ in: [...] }`, alle müssen passen. Ist ein Wert unbekannt, gilt die Bedingung als nicht erfüllt.

| Wert | Bedeutung |
|---|---|
| `zielGeschafft` | Tagesziel heute erreicht (50 XP oder Serie heute gezählt) |
| `xpHeute`, `heuteGelernt` | XP und Antworten heute |
| `serie` | Lerntage am Stück, wie die App sie zeigt |
| `schutz` | Serienschutz im Vorrat (ohne Antje-Modus 0) |
| `tageBisPruefung` | Tage bis zum Prüfungstag aus den Einstellungen |
| `tageOhneLernen` | Tage seit dem letzten Lerntag |
| `faellig` | fällige Wiederholungen (nur sichtbare Aufgaben) |
| `minuten` | Lernzeit am Tag aus den Einstellungen (Vorgabe 20) |
| `datum`, `wochentag` | heute in der Zeitzone der Person, Wochentag 1 = Montag bis 7 = Sonntag |
| `name` | Name des Kontos (nur als Platzhalter sinnvoll) |

Platzhalter in den Texten: `{serie}`, `{tageBisPruefung|Tag|Tage}` für Einzahl und Mehrzahl. Fehlt ein Wert, nimmt der Server den nächsten Text der Liste. Ziele sind die Seiten aus `ZIELE` in `pruefen.js`. Ein Ereignis löst der Server selbst aus: `mitteilungen.ausloesen("<id>", kontoId, { werte })`. Danach einen Test in `test/mitteilungen.test.js` ergänzen.

## Einbinden in eine App

Die vollständige Anleitung für den Stromplaner-Umbau (Protokoll, Ops-Format, Versionen, Schritte) steht in **[docs/STROMPLANER.md](docs/STROMPLANER.md)**.

`client/sync-client.js` (mit `client/ops.js`) ist für alle Apps gleich:

```js
import { createSyncClient } from "./sync-client.js";
import { diff } from "./ops.js";

const sync = createSyncClient({
  url: "ws://192.168.1.10:3001/ws", app: "stromplaner", appVersion: "1.1.0",
  session: id, code: "ABC123", name: "Anna",
  onDoc: (doc) => setPlan(doc),            // lokaler Stand inkl. eigener, noch unbestätigter Änderungen
  onHinweis: (h) => zeigeHinweis(h),       // überschrieben / verworfen / abgelehnt
  onUsers: (users) => setOnline(users),
});
// bei jeder Änderung:
sync.submit(diff(vorher, nachher));
```

Gleiche App-Version ist Pflicht. Tritt eine neuere Version einer leeren Sitzung bei, übernimmt die Sitzung diese Version und der Client bekommt `onMigrieren(doc)`, um den Plan anzupassen.

## Entwicklung

```bash
npm install
NETZWERKPLANER_DIR=../netzwerkplaner npm test   # Server mit mehreren Test-Clients
npm run dev
```

`src/ops.js` und `client/ops.js` sind Kopien von `src/shared/ops.js` aus dem Netzwerkplaner.

## Lizenz

Copyright 2026 Nomisimo (Momo). Lizenziert unter der [Apache License 2.0](LICENSE). Siehe auch [NOTICE](NOTICE).
