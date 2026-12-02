// MegaVideo's paywall: a one-time Ko-fi support (from 1 USD) is checked by flow.xkplugins.site against the person's Telegram
// (kino.identity). The verified state is kino.storage "supporter" = { at }. Contract: docs/superpowers/specs/2026-12-01-megavideo-paywall-design.md
import { isEs } from "./data/rows.js";
import { wordmark, WORDMARK_ASPECT } from "./ui/brand.js";

export const FLOW = "https://flow.xkplugins.site";
export const KOFI = "https://ko-fi.com/xuperplugins";
export const BLOCKED = { es: "Apoya MegaVideo para ver este título: ábrelo desde el menú de Kino.", en: "Support MegaVideo to watch this title: open it from Kino's menu." };

export const isSupporter = () => { try { return !!kino.storage.get("supporter"); } catch { return false; } };

const err = (code) => Object.assign(new Error(code), { code });

async function post(path, body) {
  let r;
  try { r = await kino.fetch(FLOW + path, { method: "POST", body: { json: body }, timeoutMs: 15000 }); } catch { throw err("network"); }
  let j = null;
  try { j = r.json(); } catch { /* not JSON */ }
  if (r.status === 429 || (j && j.error === "rate_limited")) throw err("rate_limited");
  if (!r.ok || !j) throw err("server");
  return j;
}

/**
 * Asks the server whether this Telegram account supported. Resolves `{ supporter, username?, code? }`; rejects with an Error whose
 * `code` is not_available | permission_denied | rate_limited | network | server. Only inside screen / screenEvent (kino.identity's rule).
 */
export async function verify() {
  const { challenge } = await post("/megavideo/challenge", {});
  let id;
  try { id = await kino.identity.telegram({ challenge }); } catch (e) {
    throw err(e && ["not_available", "permission_denied", "rate_limited"].includes(e.code) ? e.code : "server");
  }
  const { token, deviceKey, signature, author, codeHash } = id;
  const j = await post("/megavideo/verify", { token, challenge, deviceKey, signature, author, codeHash });
  if (j.supporter === true) { kino.storage.set("supporter", JSON.stringify({ at: Date.now() })); return { supporter: true }; }
  return { supporter: false, username: j.username || null, code: j.code || null };
}

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
/** The person as the paywall shows them: `{ u }` (Telegram username) and `code` (MV-XXXXXX), or {} when unknown. Local only. */
export async function whoami() {
  try {
    const id = await kino.identity.telegram();
    let bits = 0, n = 0, s = "";
    for (const ch of String(id.token || "").split(".")[0].replace(/-/g, "+").replace(/_/g, "/")) {
      const v = B64.indexOf(ch);
      if (v < 0) continue;
      bits = (bits << 6) | v; n += 6;
      if (n >= 8) { n -= 8; s += String.fromCharCode((bits >> n) & 255); bits &= (1 << n) - 1; }
    }
    let u = "";
    try { u = JSON.parse(s).u; } catch { /* a token with no readable payload: only the code */ }
    return { ...(typeof u === "string" && u ? { u: u.replace(/^@/, "") } : {}), code: "MV-" + String(id.id).slice(0, 6).toUpperCase() };
  } catch { return {}; }
}

const T = {
  es: {
    title: "MegaVideo es especial",
    body: "A diferencia de otros plugins, MegaVideo funciona con un servidor propio que busca, revisa y mantiene al día miles de películas y series para que siempre encuentres una copia que cargue. Ese servidor cuesta dinero cada mes.",
    pitch: "Con un aporte desde 1 dólar mantienes MegaVideo vivo para ti y para todos los que lo usan. Es un solo aporte y es para siempre.",
    askU: "Al aportar, escribe tu usuario de Telegram en el mensaje:", askCode: "Al aportar, escribe tu código en el mensaje:", askNone: "Al aportar, escribe tu usuario de Telegram en el mensaje.",
    kofi: "☕ Apoyar en Ko-fi", check: "Verificar aporte", relink: "Volver a entrar con Telegram", scan: "O escanea el código con tu celular:",
    ok: "¡Gracias por apoyar MegaVideo!",
    confirmAgain: "Confirma tu pago de nuevo: toca «Verificar aporte» otra vez.",
    notYet: (w) => `Aún no vemos tu aporte con ${w}. Ko-fi puede tardar unos minutos; revisa que escribiste tu usuario en el mensaje.`,
    not_available: "Este aparato no ha entrado con Telegram. Vuelve a entrar y reintenta.",
    permission_denied: "Activa \"Dejar que sepa mi usuario de Telegram\" en Ajustes del plugin y reintenta.",
    rate_limited: "Demasiados intentos. Espera un minuto y vuelve a intentar.",
    network: "No pudimos conectar con el servidor. Revisa tu conexión e inténtalo de nuevo.",
    server: "El servidor no pudo verificar tu aporte ahora. Inténtalo en unos minutos.",
  },
  en: {
    title: "MegaVideo is special",
    body: "Unlike other plugins, MegaVideo runs on its own server that searches, checks and keeps thousands of movies and series up to date so you can always find a copy that loads. That server costs money every month.",
    pitch: "A contribution from 1 dollar keeps MegaVideo alive for you and everyone who uses it. It is a single contribution and it is forever.",
    askU: "When you contribute, write your Telegram username in the message:", askCode: "When you contribute, write your code in the message:", askNone: "When you contribute, write your Telegram username in the message.",
    kofi: "☕ Support on Ko-fi", check: "Verify my contribution", relink: "Sign in with Telegram again", scan: "Or scan the code with your phone:",
    ok: "Thank you for supporting MegaVideo!",
    confirmAgain: "Confirm your payment again: tap «Verify my contribution» once more.",
    notYet: (w) => `We do not see your contribution with ${w} yet. Ko-fi can take a few minutes; check that you wrote your username in the message.`,
    not_available: "This device has not signed in with Telegram. Sign in again and retry.",
    permission_denied: "Turn on \"Let it know my Telegram user\" in the plugin's Settings and retry.",
    rate_limited: "Too many attempts. Wait a minute and try again.",
    network: "We could not reach the server. Check your connection and try again.",
    server: "The server could not verify your contribution right now. Try again in a few minutes.",
  },
};
export const words = () => (isEs() ? T.es : T.en);

/** The line under the buttons for `state.pwMsg` (a code of verify's errors, or "notYet"). */
export const messageFor = (code, who) => (code === "notYet" ? words().notYet(who || (isEs() ? "tu usuario" : "your username")) : words()[code] || "");

/** The paywall screen (pure view): phone and TV, D-pad friendly (every action is a button; the page scrolls). */
export function paywallView(ctx) {
  const state = (ctx && ctx.state) || {};
  const tv = ctx && ctx.device === "tv";
  const w = words();
  const who = state.pwU ? "@" + state.pwU : state.pwCode || "";
  const ask = state.pwU ? w.askU : state.pwCode ? w.askCode : w.askNone;
  const msg = messageFor(state.pwMsg, who);
  const children = [
    { type: "Image", key: "pwMark", url: wordmark(), aspect: WORDMARK_ASPECT, fit: "contain", h: 48, alt: "MegaVideo", altEn: "MegaVideo" },
    { type: "Text", key: "pwTitle", style: "h2", bold: true, textAlign: "center", text: T.es.title, textEn: T.en.title },
    { type: "Text", key: "pwBody", style: "p", textAlign: "center", text: T.es.body, textEn: T.en.body },
    { type: "Card", key: "pwPitch", variant: "filled", children: [{ type: "Column", key: "pwPitchIn", padding: 16, children: [
      { type: "Text", key: "pwPitchText", style: "h5", bold: true, textAlign: "center", text: T.es.pitch, textEn: T.en.pitch }] }] },
    { type: "Text", key: "pwAsk", style: "p", textAlign: "center", text: ask },
    ...(who ? [{ type: "Text", key: "pwWho", style: "h4", bold: true, textAlign: "center", text: who }] : []),
    { type: "ElevatedButton", key: "pwKofi", labelText: T.es.kofi, labelTextEn: T.en.kofi, onPressed: { go: { url: { href: KOFI } } } },
    ...(tv ? [
      { type: "Text", key: "pwScan", style: "caption", color: "muted", textAlign: "center", text: w.scan },
      { type: "QrImage", key: "pwQr", value: KOFI, size: 160 },
      { type: "Text", key: "pwUrl", style: "caption", color: "muted", textAlign: "center", text: KOFI }] : []),
    { type: "ElevatedButton", key: "pwCheck", labelText: T.es.check, labelTextEn: T.en.check, onPressed: "pwVerify" },
    ...(state.pwMsg === "not_available" ? [{ type: "TextButton", key: "pwRelink", labelText: T.es.relink, labelTextEn: T.en.relink, onPressed: { go: { relinkTelegram: true } } }] : []),
    ...(msg ? [{ type: "Text", key: "pwMsg", style: "p", textAlign: "center", text: msg }] : []),
  ];
  return { type: "Scaffold",
    appBar: { type: "AppBar", title: "MegaVideo", mergeWithKinoBar: true, dense: true,
      leading: { type: "IconButton", icon: "close", onPressed: "close_screen", labelText: "Cerrar", labelTextEn: "Close" } },
    body: { type: "SingleChildScrollView", key: "paywall", children: [{ type: "Column", key: "pwCol", crossAxisAlignment: "center", padding: 24, gap: 16, children }] } };
}
