// Kanal Web Push: iPhone und iPad vom Home-Bildschirm, Browser und installierte Web-Apps.
// Jeder Kanal hat dieselbe Form: { id, pruefeZiel(ziel), async senden(ziel, nachricht) } → "ok" | "weg" | "spaeter" | "fehler".
import webpush from "web-push";

// Nur an bekannte Push-Dienste senden, sonst könnte ein Konto den Server beliebige Adressen aufrufen lassen.
const DIENSTE = [/^[a-z0-9-]+(\.[a-z0-9-]+)*\.push\.apple\.com$/, /^fcm\.googleapis\.com$/, /^[a-z0-9-]+(\.[a-z0-9-]+)*\.push\.services\.mozilla\.com$/, /^[a-z0-9-]+(\.[a-z0-9-]+)*\.notify\.windows\.com$/];
const B64 = /^[A-Za-z0-9_-]+={0,2}$/;

export const pruefeZiel = (z) => {
  if (!z || typeof z !== "object" || typeof z.endpoint !== "string" || z.endpoint.length > 1000) return false;
  let u;
  try { u = new URL(z.endpoint); } catch { return false; }
  if (u.protocol !== "https:" || u.username || u.password || (u.port && u.port !== "443")) return false;
  if (!DIENSTE.some((d) => d.test(u.hostname))) return false;
  const k = z.keys || {};
  return typeof k.p256dh === "string" && B64.test(k.p256dh) && k.p256dh.length >= 80 && k.p256dh.length <= 100
    && typeof k.auth === "string" && B64.test(k.auth) && k.auth.length >= 16 && k.auth.length <= 32;
};
// Was vom Ziel gespeichert wird (nichts sonst)
export const sauberesZiel = (z) => ({ endpoint: z.endpoint, keys: { p256dh: z.keys.p256dh, auth: z.keys.auth } });

// Nutzlast nach Declarative Web Push (Safari zeigt sie auch ohne Service Worker), sonst zeigt sw.js sie an.
export const nutzlast = (n) => JSON.stringify({
  web_push: 8030,
  notification: { title: n.titel, body: n.text, navigate: n.adresse, tag: n.inhalt },
  id: n.id,
  ziel: n.ziel,
});

// schluessel: { publicKey, privateKey }, kontakt: "mailto:…" oder "https://…"
export const erstelleWebpush = ({ schluessel, kontakt, senden = webpush.sendNotification.bind(webpush) }) => ({
  id: "webpush",
  pruefeZiel,
  async senden(ziel, n) {
    const ttl = Math.max(60, Math.round((n.ablauf - Date.now()) / 1000));
    try {
      await senden(ziel, nutzlast(n), {
        vapidDetails: { subject: kontakt, publicKey: schluessel.publicKey, privateKey: schluessel.privateKey },
        TTL: ttl,
        urgency: "normal",
        topic: n.inhalt,
        timeout: 10_000,
      });
      return "ok";
    } catch (e) {
      const s = e && e.statusCode;
      if (s === 404 || s === 410) return "weg";
      if (s === 429 || (s >= 500 && s < 600) || !s) return "spaeter";
      if (s === 403) console.warn("Mitteilungen: Push-Dienst lehnt den Schlüssel ab (403)");
      return "fehler";
    }
  },
});
