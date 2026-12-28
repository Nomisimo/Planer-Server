// Web-App (app.html) aus den GitHub-Releases des Klausurplaners aktualisieren, ausgelöst von einem Admin in der App.
//
// Geladen wird nur die Datei pruefungsplaner.html des neuesten stabilen Releases aus dem festen Repo. Die Adresse baut
// der Server selbst, von außen kommt keine. Vor dem Ersetzen müssen Größe, Prüfsumme (sha256 aus der Release-Liste)
// und Versionsnummer in der Datei stimmen, sonst bleibt die alte Fassung.
//
// Für den Planer-Server selbst gibt es nur den Hinweis auf eine neue Version: Er läuft im Container und kann sich
// ohne Zugriff auf den Docker-Dienst des Hosts nicht selbst neu bauen.
import fs from "node:fs";
import crypto from "node:crypto";

const APP_REPO = "Nomisimo/Klausurplaner-";
const SERVER_REPO = "Nomisimo/Planer-Server";
const DATEI = "pruefungsplaner.html";
const MAX_BYTES = 30 * 1024 * 1024;
const MERKEN = 15 * 60_000; // GitHub erlaubt ohne Anmeldung 60 Anfragen je Stunde
const MINDESTENS = 30_000; // auch „Nach Updates suchen“ fragt höchstens so oft
const FRIST_LISTE = 8_000;
const FRIST_DATEI = 120_000;

const fehler = (status, text) => Object.assign(new Error(text), { status });

const zerlege = (v) => {
  const m = String(v || "").match(/^v?(\d+)\.(\d+)\.(\d+)(-[0-9A-Za-z.-]+)?$/);
  return m && { nums: [+m[1], +m[2], +m[3]], beta: !!m[4] };
};
// Ist a neuer als b? Eine Vorabversion (0.2.0-beta.1) ist älter als die fertige 0.2.0.
export const istNeuer = (a, b) => {
  const A = zerlege(a), B = zerlege(b);
  if (!A || !B) return false;
  for (let i = 0; i < 3; i++) if (A.nums[i] !== B.nums[i]) return A.nums[i] > B.nums[i];
  return !A.beta && B.beta;
};

// Versionsnummer aus dem Kopf der App-Datei, "" bei sehr alten Fassungen ohne Angabe
export const versionAus = (html) => (html.slice(0, 2000).match(/<meta name="version" content="([^"]{1,40})">/) || [])[1] || "";

export const erstelleAppUpdate = ({ datei, serverVersion = "", holen = fetch }) => {
  let gemerkt = null; // { zeit, app, server }
  let laeuft = null;

  const installiert = () => {
    let fd;
    try { fd = fs.openSync(datei, "r"); } catch { return null; }
    try {
      const kopf = Buffer.alloc(2000);
      return versionAus(kopf.toString("utf8", 0, fs.readSync(fd, kopf, 0, kopf.length, 0)));
    } finally { fs.closeSync(fd); }
  };

  const neuestes = async (repo) => {
    let r;
    try {
      r = await holen(`https://api.github.com/repos/${repo}/releases/latest`, { headers: { Accept: "application/vnd.github+json", "User-Agent": "planer-server" }, signal: AbortSignal.timeout(FRIST_LISTE) });
    } catch { throw fehler(502, "GitHub ist vom Server aus nicht erreichbar"); }
    if (r.status === 403 || r.status === 429) throw fehler(502, "GitHub nimmt gerade keine weiteren Anfragen an. Bitte später noch mal versuchen");
    if (!r.ok) throw fehler(502, `GitHub antwortet mit Fehler ${r.status}`);
    let d;
    try { d = await r.json(); } catch { throw fehler(502, "Antwort von GitHub ist nicht lesbar"); }
    if (!d || !zerlege(d.tag_name)) throw fehler(502, "Kein Release mit Versionsnummer gefunden");
    const a = (Array.isArray(d.assets) ? d.assets : []).find((x) => x && x.name === DATEI);
    return {
      version: d.tag_name.replace(/^v/, ""),
      tag: d.tag_name,
      url: `https://github.com/${repo}/releases/tag/${d.tag_name}`,
      sha256: ((a && String(a.digest || "").match(/^sha256:([0-9a-f]{64})$/)) || [])[1] || "",
      datei: !!a,
    };
  };

  const nachsehen = async (frisch) => {
    if (gemerkt && Date.now() - gemerkt.zeit < (frisch ? MINDESTENS : MERKEN)) return gemerkt;
    // Der Hinweis zum Server ist Beiwerk: Klappt nur er nicht, geht das Update der App trotzdem
    const [app, server] = await Promise.all([neuestes(APP_REPO), neuestes(SERVER_REPO).catch(() => null)]);
    return (gemerkt = { zeit: Date.now(), app, server });
  };

  const stand = async (frisch = false) => {
    const { app, server } = await nachsehen(frisch);
    const da = installiert();
    return {
      // Eine Fassung ohne Versionsangabe ist älter als jedes Release mit Prüfsumme
      app: { installiert: da, neueste: app.version, url: app.url, neu: app.datei && (!da || istNeuer(app.version, da)) },
      server: { installiert: serverVersion, neueste: server ? server.version : null, url: server ? server.url : null, neu: !!server && istNeuer(server.version, serverVersion) },
    };
  };

  const laden = async (rel) => {
    if (!rel.datei) throw fehler(502, `Am Release ${rel.version} hängt keine ${DATEI}`);
    if (!rel.sha256) throw fehler(502, `Zum Release ${rel.version} fehlt die Prüfsumme`);
    const teile = [];
    let n = 0;
    try {
      const r = await holen(`https://github.com/${APP_REPO}/releases/download/${rel.tag}/${DATEI}`, { headers: { "User-Agent": "planer-server" }, signal: AbortSignal.timeout(FRIST_DATEI) });
      if (!r.ok) throw fehler(502, `Download von GitHub fehlgeschlagen (Fehler ${r.status})`);
      for await (const c of r.body) {
        n += c.length;
        if (n > MAX_BYTES) throw fehler(502, "Die Datei auf GitHub ist zu groß");
        teile.push(c);
      }
    } catch (e) {
      throw e.status ? e : fehler(502, "Download von GitHub abgebrochen. Bitte noch mal versuchen");
    }
    const bytes = Buffer.concat(teile);
    if (crypto.createHash("sha256").update(bytes).digest("hex") !== rel.sha256) throw fehler(502, "Die geladene Datei passt nicht zur Prüfsumme. Es bleibt bei der bisherigen Version");
    const kopf = bytes.toString("utf8", 0, 2000);
    if (!/^\s*<!doctype html/i.test(kopf) || versionAus(kopf) !== rel.version) throw fehler(502, "Die geladene Datei ist nicht die erwartete Version. Es bleibt bei der bisherigen");
    return bytes;
  };

  const einspielen = async () => {
    const { app } = await nachsehen(true);
    const vorher = installiert();
    if (vorher && !istNeuer(app.version, vorher)) return { ok: true, geaendert: false, version: vorher };
    const bytes = await laden(app);
    const tmp = `${datei}.${process.pid}.update.tmp`;
    fs.writeFileSync(tmp, bytes);
    fs.renameSync(tmp, datei);
    return { ok: true, geaendert: true, version: app.version, vorher };
  };

  // Zwei Admins gleichzeitig: beide bekommen das Ergebnis desselben Durchlaufs
  const aktualisieren = () => (laeuft ||= einspielen().finally(() => { laeuft = null; }));

  return { stand, aktualisieren };
};
