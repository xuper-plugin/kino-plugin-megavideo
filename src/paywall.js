// MegaVideo's welcome: an invitation to support the server (Ko-fi or Cafecito), voluntary since 2026-12-02 (owner's decision:
// no payment is required). The first visit shows it once; "Ingresar" stores kino.storage "supporter" = { at } and opens MegaVideo.
// The key keeps its old name so whoever already got in stays in.
// The look is a cinema ticket ("Tu boleta") over faint posters of the catalog. A pure view; phone sizes are the drawing's 404 dp,
// TV its 960 x 540.
import { readCartelera } from "./data/cartelera.js";
import { caps } from "./ui/caps.js";
import { snap, sp } from "./ui/shell.js";
import { CLEAR, TICKET_PHONE, TICKET_TV, WORDMARK_TICKET, POSTER_SHADE, POSTER_SHADE_TV } from "./ui/art.js";

export const KOFI = "https://ko-fi.com/xuperplugins";
export const CAFECITO = "https://cafecito.app/xuperpluginx";

/** Whether the person already went past the welcome. */
export const isSupporter = () => { try { return !!kino.storage.get("supporter"); } catch { return false; } };
export const enter = () => kino.storage.set("supporter", JSON.stringify({ at: Date.now() }));

const T = {
  es: {
    admit: "ADMITE UNA PERSONA", free: "Entrada gratis",
    server: "Un servidor propio busca y revisa miles de copias para que siempre encuentres una que cargue.",
    help: "¿Nos ayudas con la función?", voluntary: "Es voluntario, desde 1 dólar.",
    show: "Función: hoy, a la hora que quieras",
    tvFree: "Entrada\ngratis", tvHelp: "¿Nos ayudas\ncon la función?",
    tvBody: "Un servidor propio revisa miles de copias para que siempre encuentres una que cargue. Es voluntario, desde 1 dólar.",
    kofi: "☕ Ko-fi", cafecito: "☕ Cafecito", scan: "Para apoyar, escanea con tu celular:",
    enter: "Ingresar ahora", enterHint: "Puedes entrar ahora, apoyes o no.",
  },
  en: {
    admit: "ADMIT ONE", free: "Free entry",
    server: "Our own server searches and checks thousands of copies so you always find one that loads.",
    help: "Will you help with the show?", voluntary: "It is voluntary, from 1 dollar.",
    show: "Showtime: today, whenever you like",
    tvFree: "Free\nentry", tvHelp: "Will you help\nwith the show?",
    tvBody: "Our own server checks thousands of copies so you always find one that loads. It is voluntary, from 1 dollar.",
    kofi: "☕ Ko-fi", cafecito: "☕ Cafecito", scan: "To support, scan with your phone:",
    enter: "Enter now", enterHint: "You can come in now, whether you support or not.",
  },
};

const FILL = { top: 0, left: 0, right: 0, bottom: 0 };
/** On a tablet, or a phone on its side, the page stays a phone wide, in the middle. */
const PHONE = { fill: true, alignSelf: "center", maxWidth: { medium: 480, expanded: 480 } };
const pct = (v, of) => `${Math.round((v / of) * 1e6) / 1e4}%`;
const img = (key, url, aspect, extra) => ({ type: "Image", key, url, fit: "cover", ...(aspect ? { aspect } : {}), alt: "", altEn: "", ...extra });
const text = (key, id, style, extra) => ({ type: "Text", key, style, ...extra, text: T.es[id], textEn: T.en[id] });
const column = (key, positioned, children, extra) => ({ type: "Column", key, positioned, crossAxisAlignment: "stretch", ...extra, children });
const mark = () => ({ type: "Image", key: "pwMark", url: WORDMARK_TICKET, aspect: "239:64", fit: "contain", h: 24, alignSelf: "start", alt: "MegaVideo", altEn: "MegaVideo" });

/** The big button; its key is the event's name (screenEvent's "open" puts the focus on it). */
const enterButton = (extra) => ({ type: "Row", key: "pwEnter", background: "primary", radius: "full", justify: "center", crossAxisAlignment: "center",
  gap: 8, onTap: "pwEnter", autofocus: true, ...extra, children: [{ type: "Icon", key: "pwEnterI", name: "play" }, text("pwEnterT", "enter", "h4", { bold: true, maxLines: 1 })] });
const coffee = (key, id) => ({ type: "Row", key, weight: 1, background: "surface", radius: "full", justify: "center", padding: { y: 16 }, onTap: key,
  children: [text(key + "T", id, "p", { bold: true, maxLines: 1 })] });

/** Up to 12 posters of the kept cartelera, in whole rows of 4; none with fewer than 8 (or no file yet: the welcome asks for nothing). */
function posters() {
  const d = readCartelera();
  if (!d) return [];
  const urls = [...new Set([d.hero.map((h) => h.card), d.top10, ...d.rows.map((r) => r.items), ...d.dates.map((x) => x.items)].flat().map((c) => c.poster))];
  return urls.length < 8 ? [] : urls.slice(0, Math.min(12, urls.length - (urls.length % 4)));
}
/** Kino turns no picture: the drawing's 6 degree tilt is each column sitting [rise] dp higher than the one at its left. */
const mosaic = (urls, W, H, width, stepX, stepY, rise, opacity) => urls.map((url, i) => img("pwPoster" + i, url, "2:3", { radius: "medium", opacity,
  positioned: { left: pct((i % 4) * stepX, W), top: pct(Math.floor(i / 4) * stepY + (3 - (i % 4)) * rise, H), width: pct(width, W) } }));

/** The phone: the page scrolls and the buttons stay at its foot. On its side there is no room for the ticket: the words alone. */
function phone(ctx, c) {
  const low = !!(ctx && ctx.size && ctx.size.heightClass === "compact");
  const narrow = !(ctx && ctx.size && ctx.size.widthClass !== "compact");
  const urls = !low && narrow ? posters() : [];
  const words = (key, top, bottom, children) => ({ type: "Column", key, gap: 8, ...PHONE, crossAxisAlignment: "stretch",
    padding: { start: sp(24 + c.insets.left), end: sp(24 + c.insets.right), top, bottom }, children });
  const at = (y) => ({ left: pct(50, 404), width: pct(304, 404), top: pct(y, 464) });
  const ticket = { type: "Stack", key: "pwTicket", ...PHONE, children: [
    img("pwTicketBox", CLEAR, "404:464"),
    img("pwTicketArt", TICKET_PHONE, "404:464", { positioned: FILL }),
    column("pwTop", at(22), [
      mark(),
      text("pwAdmit", "admit", "label", { bold: true, padding: { top: 8 } }),
      text("pwFree", "free", "h1", { bold: true }),
      text("pwServer", "server", "p"),
    ], { gap: 8 }),
    column("pwAsk", at(286), [text("pwHelp", "help", "h4", { bold: true }), text("pwVoluntary", "voluntary", "p")], { gap: 4 }),
  ] };
  return [
    ...(urls.length ? [{ type: "Stack", key: "pwMosaic", positioned: { top: 0, left: 0, right: 0 }, children: [
      img("pwMosaicBox", CLEAR, "404:496"),
      ...mosaic(urls, 404, 496, 96, 103, 152, 13, 0.33),
      img("pwShade", POSTER_SHADE, "404:496", { positioned: FILL }),
    ] }] : []),
    { type: "Column", key: "pwPage", positioned: FILL, crossAxisAlignment: "stretch", children: [
      { type: "SingleChildScrollView", key: "paywall", flex: 1, gap: 0, children: [{ type: "Column", key: "pwCol", fill: true, crossAxisAlignment: "center", children: [ // fill: without it the column is as wide as its child and centres nothing
        { type: "Spacer", key: "pwGap", h: snap(c.insets.top + (low ? 16 : 48)) },
        low ? words("pwWords", 0, 16, [
          text("pwFree", "free", "h2", { bold: true, textAlign: "center" }),
          text("pwServer", "server", "p", { textAlign: "center" }),
          text("pwHelp", "help", "h4", { bold: true, textAlign: "center" }),
          text("pwVoluntary", "voluntary", "p", { textAlign: "center" }),
        ]) : ticket,
      ] }] },
      { type: "Column", key: "pwFoot", crossAxisAlignment: "center", children: [words("pwButtons", 8, sp(16 + c.insets.bottom), [
        { type: "Row", key: "pwCoffee", gap: 12, children: [coffee("pwKofi", "kofi"), coffee("pwCafecito", "cafecito")] },
        enterButton({ padding: { x: 16, y: 16 } }),
        text("pwEnterHint", "enterHint", "caption", { color: "muted", textAlign: "center" }),
      ])] },
    ] },
  ];
}

/** A QR of 184 dp: placed by hand because Kino's own sizes stop at 30% of the TV's height (162 dp). Its white is its box. */
const qr = (key, value, name, x) => [
  { type: "QrImage", key, value, labelText: name, positioned: { left: pct(x, 960), top: pct(317, 540), width: 184, height: 184 } },
  { type: "Column", key: key + "Name", crossAxisAlignment: "center", positioned: { left: pct(x, 960), top: pct(505, 540), width: 184 },
    children: [{ type: "Text", key: key + "T", style: "label", bold: true, text: name }] },
];

/** The TV: the ticket on the left; on the right the words, the button and the two codes (nothing to open with the remote). */
function tv() {
  const at = (x, y, w, h) => ({ left: pct(x, 960), top: pct(y, 540), width: pct(w, 960), height: pct(h, 540) });
  const right = (y) => ({ left: pct(500, 960), width: pct(412, 960), top: pct(y, 540) });
  const inTicket = (y) => ({ left: pct(98, 960), width: pct(304, 960), top: pct(y, 540) });
  const urls = posters();
  return [
    { type: "SingleChildScrollView", key: "paywall", gap: 0, positioned: FILL, children: [{ type: "Stack", key: "pwTv", children: [
      img("pwTvBox", CLEAR, "960:540"),
      ...mosaic(urls, 960, 540, 142, 150, 224, 16, 0.3),
      ...(urls.length ? [img("pwShade", POSTER_SHADE_TV, "16:9", { positioned: FILL })] : []),
      img("pwTicketArt", TICKET_TV, "500:540", { positioned: at(0, 0, 500, 540) }),
      column("pwTop", inTicket(94), [
        mark(),
        text("pwAdmit", "admit", "label", { bold: true, padding: { top: 12 } }),
        text("pwFree", "tvFree", "h1", { bold: true }),
      ], { gap: 8 }),
      column("pwShowBox", inTicket(352), [text("pwShow", "show", "h4", { bold: true })]),
      // anchored by its foot: more lines grow upwards, never over the button
      column("pwWords", { left: pct(500, 960), width: pct(412, 960), bottom: pct(540 - 188, 540) }, [
        text("pwTitle", "tvHelp", "h2", { bold: true }),
        text("pwBody", "tvBody", "p"),
      ], { gap: 4 }),
      enterButton({ positioned: at(500, 196, 412, 58) }),
      column("pwHint", right(262), [text("pwEnterHint", "enterHint", "caption", { color: "muted", textAlign: "center" })]),
      column("pwScanBox", right(290), [text("pwScan", "scan", "label", { bold: true })]),
      ...qr("pwQr", KOFI, "Ko-fi", 500),
      ...qr("pwQr2", CAFECITO, "Cafecito", 714),
    ] }] },
  ];
}

/** The welcome screen: phone and TV. */
export function paywallView(ctx) {
  const onTv = !!ctx && ctx.device === "tv";
  const c = caps(ctx);
  const bar = !onTv && !c.immersive;
  return { type: "Scaffold",
    ...(c.immersive ? { immersive: true } : {}),
    // TV: no app bar of the plugin's (Kino's own bar, with its close, is shown instead). Kino < 1.1.2 drops the D-pad focus
    // when the enter button turns busy and it lands on the screen's first stop: with the plugin's X there a second OK closed it.
    ...(bar ? { appBar: { type: "AppBar", title: "MegaVideo", mergeWithKinoBar: true, dense: true,
      leading: { type: "IconButton", icon: "close", onPressed: "close_screen", labelText: "Cerrar", labelTextEn: "Close" } } } : {}),
    body: { type: "Stack", key: "pwRoot", ...(bar ? { flex: 1 } : {}), children: onTv ? tv() : phone(ctx, c) } };
}
