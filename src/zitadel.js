// Anmeldung am Prüfungsplaner über Zitadel (OpenID Connect, Code-Fluss mit PKCE, ohne Client-Geheimnis).
// Abgeschaltet, solange ZITADEL_ISSUER, ZITADEL_CLIENT_ID und OEFFENTLICHE_URL nicht gesetzt sind.
//
// GET /lernen/anmelden   leitet zu Zitadel (Merkzettel im Cookie, signiert, 30 Minuten gültig)
// GET /lernen/callback   holt das Token direkt beim Login-Server, ordnet das Konto über die feste
//                        Zitadel-Nummer (sub) zu oder legt es an und gibt der Web-App ein eigenes Token
//
// Android-App (und andere Apps ohne eigenen Browser-Speicher auf dem Server):
// GET  /lernen/app-info            { zitadel: true, knopf } – zeigt der App, dass es den Knopf gibt
// GET  /lernen/anmelden?app=<c>    wie oben, c = base64url(SHA-256(geheim)), geheim kennt nur die App
// …    /lernen/callback            springt statt zur Web-App zurück in die App: <ZITADEL_APP_RUECKWEG>?code=…
// POST /lernen/app-token           { code, geheim } → { token, name }; Code gilt 2 Minuten und nur einmal.
//                                  Wer den Rücksprung abfängt, hat ohne das Geheimnis nichts davon.
//
// Die Web-App unter /lernen zeigt immer zuerst ihre eigene Anmeldung mit Name und Passwort. Ein kleines Skript
// setzt darunter den Knopf „Mit Zitadel anmelden“, von selbst leitet nichts zu Zitadel weiter.
// So kommen auch Konten hinein, die ein Admin in der App angelegt hat und die es in Zitadel nicht gibt.
// Wer über Zitadel kam, kann in der App zusätzlich ein Passwort setzen (ein altes gibt es nicht).
import crypto from "node:crypto";

const MERKZETTEL_SEK = 1800;
const APP_CODE_SEK = 120;
const APP_CHALLENGE = /^[A-Za-z0-9_-]{43}$/;
const COOKIE = "pp_zitadel";

const b64 = (buf) => Buffer.from(buf).toString("base64url");
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

export const zitadelAusUmgebung = (env = process.env) => {
  const issuer = (env.ZITADEL_ISSUER || "").replace(/\/+$/, "");
  const clientId = env.ZITADEL_CLIENT_ID || "";
  const basis = (env.OEFFENTLICHE_URL || "").replace(/\/+$/, "");
  if (!issuer || !clientId || !basis) return null;
  return {
    issuer, clientId, basis,
    org: env.ZITADEL_ORG || "",
    admins: (env.ZITADEL_ADMINS || "").split(",").map((s) => s.trim()).filter(Boolean),
    tokenTage: +(env.ZITADEL_TOKEN_TAGE || 7) || 7,
    knopf: env.ZITADEL_KNOPF || "Mit Zitadel anmelden",
    appRueckweg: /^[a-z][a-z0-9+.-]*:\/\/[^\s"'<>]*$/i.test(env.ZITADEL_APP_RUECKWEG || "") ? env.ZITADEL_APP_RUECKWEG : "dev.pruefungsplaner://anmeldung",
  };
};

// Knopf direkt unter „Anmelden“ im Formular der App (gleiche Klassen, also gleiche Größe), solange kein Token da ist.
// Findet er das Formular nach 5 s nicht (andere Fassung der App), schwebt er oben, damit niemand ausgesperrt ist.
const kopfSkript = (knopf) => `<script>(function(){var T="pruefungsplaner:token",start=Date.now();
document.addEventListener("DOMContentLoaded",function(){var b=document.createElement("button");b.type="button";b.className="primary big";
b.textContent=${JSON.stringify(knopf).replace(/</g, "\\u003c")};b.onclick=function(){location.href="/lernen/anmelden"};
var f=function(){var t="";try{t=localStorage.getItem(T)}catch(e){}
var n=document.getElementById("login-name"),z=n&&n.form;
if(t||!z&&Date.now()-start<5000){if(b.parentNode)b.remove();return}
z=z||document.body;if(b.parentNode===z)return;
b.style.cssText="background:#2f6f4e;border-color:#2f6f4e;color:#fff;box-shadow:0 4px 0 #1d4531;"+
(z===document.body?"position:fixed;z-index:2147483647;left:50%;transform:translateX(-50%);top:calc(env(safe-area-inset-top) + 12px)":"");
z.appendChild(b)};
f();new MutationObserver(f).observe(document.body,{childList:true,subtree:true});setInterval(f,1000)})})();</script>`;

export const erstelleZitadel = (cfg, { zitadelKonto, holen = fetch }) => {
  const schluessel = crypto.randomBytes(32); // Merkzettel gelten nur bis zum Neustart
  const siegel = (t) => crypto.createHmac("sha256", schluessel).update(t).digest("base64url");
  const rueckweg = `${cfg.basis}/lernen/callback`;
  const sicher = cfg.basis.startsWith("https://") ? "; Secure" : "";
  const kopf = kopfSkript(cfg.knopf);
  const appRueckweg = cfg.appRueckweg || "dev.pruefungsplaner://anmeldung";
  const appCodes = new Map(); // code -> { challenge, konto, bis }

  const seite = (res, status, titel, text, extraKopf = "") => {
    res.writeHead(status, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
    res.end(`<!DOCTYPE html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">` +
      `<title>${esc(titel)}</title>${extraKopf}</head><body style="font:16px system-ui,sans-serif;background:#121212;color:#eee;` +
      `max-width:32em;margin:15vh auto;padding:0 1em"><h1 style="font-size:1.3em">${esc(titel)}</h1><p>${text}</p></body></html>`);
  };
  const fehlerSeite = (res, text) => seite(res, 400, "Anmeldung fehlgeschlagen",
    `${esc(text)}</p><p><a style="color:#9fd6b4" href="/lernen/anmelden">Nochmal versuchen</a> · <a style="color:#9fd6b4" href="/lernen">Mit Name und Passwort</a>`);

  const leseCookie = (req) => {
    for (const teil of String(req.headers.cookie || "").split(/;\s*/)) {
      const i = teil.indexOf("=");
      if (i > 0 && teil.slice(0, i) === COOKIE) return teil.slice(i + 1);
    }
    return "";
  };

  const anmelden = (req, res, url) => {
    const app = url.searchParams.get("app") || "";
    if (app && !APP_CHALLENGE.test(app)) return fehlerSeite(res, "Die App hat eine ungültige Anfrage geschickt.");
    const [state, nonce, verifier] = [0, 0, 0].map(() => b64(crypto.randomBytes(32)));
    const q = new URLSearchParams({
      client_id: cfg.clientId, response_type: "code", redirect_uri: rueckweg,
      scope: ["openid", "profile", ...(cfg.org ? [`urn:zitadel:iam:org:id:${cfg.org}`, "urn:zitadel:iam:user:resourceowner"] : [])].join(" "),
      state, nonce, code_challenge: b64(crypto.createHash("sha256").update(verifier).digest()), code_challenge_method: "S256",
    });
    const zettel = [state, nonce, verifier, Math.floor(Date.now() / 1000), app].join(".");
    res.writeHead(302, {
      Location: `${cfg.issuer}/oauth/v2/authorize?${q}`, "Cache-Control": "no-store",
      "Set-Cookie": `${COOKIE}=${zettel}.${siegel(zettel)}; Path=/lernen; Max-Age=${MERKZETTEL_SEK}; HttpOnly; SameSite=Lax${sicher}`,
    });
    res.end();
  };

  const callback = async (req, res, url) => {
    const teile = leseCookie(req).split(".");
    const zettel = teile.slice(0, 5).join(".");
    const gut = teile.length === 6 && crypto.timingSafeEqual(Buffer.from(siegel(zettel)), Buffer.from(teile[5].padEnd(43).slice(0, 43)));
    const [state, nonce, verifier, zeit, app] = teile;
    const loeschen = `${COOKIE}=; Path=/lernen; Max-Age=0; HttpOnly; SameSite=Lax${sicher}`;
    res.setHeader("Set-Cookie", loeschen);
    if (url.searchParams.get("error")) return fehlerSeite(res, "Der Login-Server hat die Anmeldung abgebrochen.");
    if (!gut || Date.now() / 1000 - +zeit > MERKZETTEL_SEK || url.searchParams.get("state") !== state) return fehlerSeite(res, "Die Anmeldung ist abgelaufen.");
    const code = url.searchParams.get("code") || "";
    if (!code || code.length > 1024) return fehlerSeite(res, "Die Antwort vom Login-Server ist unvollständig.");

    let d;
    try {
      const r = await holen(`${cfg.issuer}/oauth/v2/token`, {
        method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
        body: new URLSearchParams({ grant_type: "authorization_code", code, client_id: cfg.clientId, redirect_uri: rueckweg, code_verifier: verifier }).toString(),
        signal: AbortSignal.timeout(10000),
      });
      if (r.status >= 500) throw new Error(`HTTP ${r.status}`);
      if (r.status !== 200) return fehlerSeite(res, "Die Anmeldung ist abgelaufen.");
      d = await r.json();
    } catch (e) {
      console.log(`Zitadel nicht erreichbar: ${e.message}`);
      return seite(res, 502, "Login-Server nicht erreichbar", `Bitte später nochmal versuchen.</p><p><a style="color:#9fd6b4" href="/lernen">Mit Name und Passwort anmelden</a>`);
    }

    // Das id_token kommt direkt über geprüftes TLS vom Login-Server, nicht über den Browser
    // (OpenID Connect Core 3.1.3.7 Punkt 6: die Signaturprüfung darf dann entfallen).
    let c;
    try { c = JSON.parse(Buffer.from(String(d.id_token).split(".")[1], "base64url").toString("utf8")); } catch { return fehlerSeite(res, "Die Antwort vom Login-Server ist unlesbar."); }
    const aud = Array.isArray(c.aud) ? c.aud : [c.aud];
    const ok = c.iss === cfg.issuer && aud.includes(cfg.clientId) && (c.azp === undefined || c.azp === cfg.clientId)
      && c.exp > Date.now() / 1000 && typeof c.nonce === "string" && c.nonce === nonce && /^[\w-]{1,64}$/.test(String(c.sub || ""));
    if (!ok) return fehlerSeite(res, "Die Antwort vom Login-Server passt nicht.");
    if (cfg.org && c["urn:zitadel:iam:user:resourceowner:id"] !== cfg.org) return fehlerSeite(res, "Dieses Konto gehört nicht zur richtigen Organisation.");

    const name = c.preferred_username || c.name || c.given_name || "";
    if (app) {
      // Android-App: Einmal-Code statt Token; das Konto wird erst beim Einlösen angelegt bzw. angemeldet
      const jetzt = Date.now();
      for (const [k, v] of appCodes) if (v.bis < jetzt) appCodes.delete(k);
      if (appCodes.size > 1000) return fehlerSeite(res, "Gerade zu viele Anmeldungen. Bitte gleich nochmal versuchen.");
      const code = b64(crypto.randomBytes(32));
      appCodes.set(code, { challenge: app, konto: { sub: String(c.sub), name, admin: cfg.admins.includes(String(c.sub)), tage: cfg.tokenTage }, bis: jetzt + APP_CODE_SEK * 1000 });
      const ziel = `${appRueckweg}${appRueckweg.includes("?") ? "&" : "?"}code=${code}`;
      console.log(`Lernen: Zitadel-Anmeldung für die App („${name}“), warte auf Einlösen`);
      return seite(res, 200, "Angemeldet", `<a style="display:inline-block;margin-top:.5em;padding:12px 22px;border-radius:999px;background:#2f6f4e;color:#fff;` +
        `text-decoration:none;font-weight:600" href="${esc(ziel)}">Zurück zur App</a></p><p style="color:#aaa">Öffnet sich die App nicht von selbst, den Knopf antippen. Danach kannst du dieses Fenster schließen.`,
        `<script>location.href=${JSON.stringify(ziel).replace(/</g, "\\u003c")}</script>`);
    }
    const { token, konto } = zitadelKonto({ sub: String(c.sub), name, admin: cfg.admins.includes(String(c.sub)), tage: cfg.tokenTage });
    console.log(`Lernen: Anmeldung über Zitadel als „${konto.name}“`);
    // Token in den Speicher der Web-App legen, dann zur App
    seite(res, 200, "Angemeldet", "Weiter zum Prüfungsplaner …",
      `<script>try{localStorage.setItem("pruefungsplaner:token",${JSON.stringify(token)});localStorage.removeItem("pruefungsplaner:ohne-server")}catch(e){}location.replace("/lernen")</script>`);
  };

  const appToken = async (req, res, { json, lesen }) => {
    let b;
    try { b = (await lesen(req)) || {}; } catch { return json(res, 400, { error: "Ungültige Anfrage" }); }
    const code = typeof b.code === "string" ? b.code : "";
    const geheim = typeof b.geheim === "string" ? b.geheim : "";
    const e = appCodes.get(code);
    if (e) appCodes.delete(code); // nur ein Versuch je Code
    const passt = e && e.bis >= Date.now() && geheim.length >= 32 && geheim.length <= 200 &&
      crypto.timingSafeEqual(Buffer.from(b64(crypto.createHash("sha256").update(geheim).digest())), Buffer.from(e.challenge));
    if (!passt) return json(res, 400, { error: "Die Anmeldung ist abgelaufen. Bitte nochmal versuchen." });
    const { token, konto } = zitadelKonto(e.konto);
    console.log(`Lernen: Anmeldung über Zitadel als „${konto.name}“ (App)`);
    return json(res, 200, { token, name: konto.name });
  };

  return {
    // Skript, das vor die App in <head> kommt
    kopf,
    behandle: async (req, res, url, p, ctx = {}) => {
      if (p[0] !== "lernen" || p.length !== 2) return false;
      if (p[1] === "app-token" && req.method === "POST" && ctx.json && ctx.lesen) return await appToken(req, res, ctx), true;
      if (req.method !== "GET") return false;
      if (p[1] === "app-info" && ctx.json) return ctx.json(res, 200, { zitadel: true, knopf: cfg.knopf }), true;
      if (p[1] === "anmelden") return anmelden(req, res, url), true;
      if (p[1] === "callback") return await callback(req, res, url), true;
      return false;
    },
  };
};
