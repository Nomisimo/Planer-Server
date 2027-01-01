// Antworten komprimiert ausliefern (Brotli, sonst gzip). Aufgaben und Web-App sind mehrere MB groß,
// am Handy macht das beim Öffnen den größten Unterschied. Ein Reverse-Proxy davor lässt fertig Komprimiertes in Ruhe.
import fs from "node:fs";
import zlib from "node:zlib";
import crypto from "node:crypto";
import { promisify } from "node:util";

const AB = 1400; // darunter passt alles in ein Netzwerkpaket
const br = promisify(zlib.brotliCompress), gz = promisify(zlib.gzip);

// Womit darf geantwortet werden? "br", "gzip" oder "" (unkomprimiert)
export const kodierung = (req) => {
  const geht = new Set();
  for (const teil of String((req && req.headers["accept-encoding"]) || "").toLowerCase().split(",")) {
    const [name, ...rest] = teil.split(";").map((s) => s.trim());
    if (!rest.some((x) => /^q=0(\.0*)?$/.test(x))) geht.add(name);
  }
  return geht.has("br") ? "br" : geht.has("gzip") ? "gzip" : "";
};

const packe = (buf, art, stufe) => {
  if (art === "br") return br(buf, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: stufe, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: buf.length } });
  if (art === "gzip") return gz(buf);
  return Promise.resolve(buf);
};

export const sendeJson = (res, status, body) => {
  const text = JSON.stringify(body);
  const kopf = { "Content-Type": "application/json; charset=utf-8" };
  const art = text && text.length > AB ? kodierung(res.req) : "";
  if (!art) { res.writeHead(status, kopf); res.end(text); return; }
  packe(Buffer.from(text), art, 4).then(
    (b) => { res.writeHead(status, { ...kopf, "Content-Encoding": art, Vary: "Accept-Encoding" }); res.end(b); },
    () => { res.writeHead(status, kopf); res.end(text); },
  );
};

// Proxys hängen an den ETag gern etwas an: W/"abc" oder "abc-gzip"
const kern = (t) => t.trim().replace(/^W\//, "").replace(/^"|"$/g, "").replace(/[-;](gzip|br)$/, "");
export const unveraendert = (req, etag) => String(req.headers["if-none-match"] || "").split(",").some((t) => t.trim() && kern(t) === kern(etag));

// Liefert eine HTML-Datei aus dem Speicher, komprimiert und mit ETag. Geändert wird nur neu gelesen, wenn die Datei neu ist.
export const erstelleSeite = (datei, aendern = (html) => html) => {
  let da = null; // { marke, roh, etag, gepackt: { br, gzip } als Promise }
  return async (req, res) => {
    const s = fs.statSync(datei);
    const marke = `${s.mtimeMs}|${s.size}|${s.ino}`;
    if (!da || da.marke !== marke) {
      const roh = Buffer.from(aendern(fs.readFileSync(datei, "utf8")));
      da = { marke, roh, etag: `"${crypto.createHash("sha256").update(roh).digest("hex").slice(0, 24)}"`, gepackt: {} };
    }
    const d = da;
    const kopf = { "Cache-Control": "no-cache", ETag: d.etag, Vary: "Accept-Encoding" };
    if (unveraendert(req, d.etag)) { res.writeHead(304, kopf); res.end(); return; }
    const art = kodierung(req);
    const inhalt = art ? await (d.gepackt[art] ||= packe(d.roh, art, 5)) : d.roh;
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", ...kopf, ...(art ? { "Content-Encoding": art } : {}), "Content-Length": inhalt.length });
    res.end(inhalt);
  };
};
