// The Cine home on the phone: the hero carousel edge to edge under the floating pill and Search, then the rows. It is a pure view
// of `data` (src/data/home.js loads it by an event); without data it draws skeletons, or a retry banner when the load failed.
import { caps } from "./caps.js";
import { shell, snap, sp } from "./shell.js";
import { heroSlides, heroView, heroSkeleton } from "./hero.js";
import { homeRows } from "./rows.js";
import { LOGO, LOGO_ASPECT } from "../logo.js";
import { readCartelera, carteleraStale } from "../data/cartelera.js";
import { carteleraBody } from "./cartelera.js";

export const PIN_YES = "pinYes";
export const PIN_NO = "pinNo";
/** Once, on a phone: invite the person to pin MegaVideo to Android's home screen (Kino's go.addShortcut; the launcher confirms). */
export const askPin = (ctx) => !(ctx && ctx.device === "tv") && !homeBusy(ctx) && (() => { try { return !kino.storage.get("pin1"); } catch { return false; } })();
// Kino runs one call at a time and drops a go.addShortcut answered more than 5 s after the tap: the card waits until no homeTick is
// due (the home's load or its TMDB logos), so an "Agregar" never queues behind one.
const homeBusy = (ctx) => { const s = (ctx && ctx.state) || {}; return !!(s.homeLoad || s.homeLogo); };
// flat on purpose (a Column, no Card): Kino's node depth limit
const pinInvite = () => ({ type: "Column", key: "home-pin", background: "surfaceVariant", radius: "large", padding: 16, gap: 12, children: [
  { type: "Row", key: "home-pin-r", crossAxisAlignment: "center", gap: 12, children: [
    { type: "Icon", key: "home-pin-av", name: "home", color: "primary" },
    { type: "Text", key: "home-pin-h", style: "p", bold: true, flex: 1, text: "Agrega MegaVideo a tu pantalla de inicio", textEn: "Add MegaVideo to your home screen" },
  ] },
  { type: "Text", key: "home-pin-s", style: "caption", color: "muted", text: "Ábrelo de un toque, sin buscarlo en Kino.", textEn: "Open it with one tap, without looking for it in Kino." },
  { type: "Row", key: "home-pin-b", fill: true, justify: "end", gap: 8, children: [
    { type: "TextButton", key: "home-pin-no", labelText: "Ahora no", labelTextEn: "Not now", onPressed: { event: PIN_NO } },
    { type: "Button", variant: "primary", key: "home-pin-yes", icon: "add", labelText: "Agregar", labelTextEn: "Add", onPressed: { event: PIN_YES } },
  ] },
] });

/** The same invite in one row, for "La cartelera": the icon, a line, Add and a cross. */
const pinRow = () => ({ type: "Row", key: "home-pin", background: "surface", radius: "large", padding: { top: 8, bottom: 8, start: 12, end: 4 }, gap: 8, crossAxisAlignment: "center", children: [
  { type: "Image", key: "home-pin-av", url: LOGO, aspect: LOGO_ASPECT, fit: "contain", h: 32, radius: "medium", alt: "", altEn: "" },
  { type: "Text", key: "home-pin-h", style: "p", bold: true, flex: 1, maxLines: 2, text: "Ponla en tu pantalla de inicio", textEn: "Put it on your home screen" },
  { type: "TextButton", key: "home-pin-yes", labelText: "Agregar", labelTextEn: "Add", onPressed: { event: PIN_YES } },
  { type: "IconButton", key: "home-pin-no", icon: "close", labelText: "Ahora no", labelTextEn: "Not now", onPressed: { event: PIN_NO } },
] });

export const HOME_TICK = "homeTick"; // the timer event that loads the data (a state flag `homeLoad` keeps it running)
export const HOME_RETRY = "homeRetry";
const LOAD_MS = 1000; // Kino's shortest timer

const gen = (state) => { const n = Math.trunc(Number(state && state.homeGen)); return Number.isFinite(n) && n > 0 ? n : 0; };
/**
 * The load timer's event name: Retry gives it a new one ("homeTick", then "homeTick.<n>"), as Kino switches a timer off by name
 * after failed ticks. A name is ^[A-Za-z0-9._~-]{1,128}$.
 */
export const homeTickEvent = (state) => (gen(state) > 0 ? `${HOME_TICK}.${gen(state)}` : HOME_TICK);
/** Whether [name] is a load timer's event (any generation). */
export const isHomeTick = (name) => /^homeTick(\.\d+)?$/.test(String(name));
/** The next generation of the timer's name, for Retry. */
export const nextHomeGen = (state) => gen(state) + 1;

/** The root fields of a home screen: the load timer while `state.homeLoad` is set, or `waiting` (no data and no failure: a draw that never had one asked for). */
export const loadRoot = (state, waiting = false) => (state && (state.homeLoad || state.homeLogo)) || waiting ? { every: { ms: LOAD_MS, event: homeTickEvent(state) } } : {};

const railSkeleton = (n) => ({ type: "Column", key: "skel" + n, gap: 8, children: [
  { type: "Skeleton", key: `skelT${n}`, shape: "line", width: 120 },
  { type: "Row", key: `skelR${n}`, gap: 12, children: [1, 2, 3].map((i) => ({ type: "Skeleton", key: `sk${n}c${i}`, shape: "card", flex: 1 })) },
] });

/** The root fields of a section's screen: the load timer, and Back to the first section from any other one. */
export const sectionRoot = (state, section, waiting = false) => ({ ...loadRoot(state, waiting), ...(section === "home" ? {} : { onBack: "nav.home" }) });

const pctOf = (v) => Math.max(0, Math.min(100, Math.round(Number(v) || 0)));
/**
 * The discreet line on top: "Importando catálogo… N %" while the rest of the base is still coming in (`state.importing`), else
 * "Actualizando catálogo…" while the Reload button's changes are being applied (`state.updating`); `[]` when neither.
 */
/** 2397 -> "2.397" (Spanish) / "2,397" (English). */
const thousands = (n, sep) => String(Math.max(0, Math.trunc(Number(n) || 0))).replace(/\B(?=(\d{3})+(?!\d))/g, sep);

/**
 * The banner on top while the catalog comes in (owner's ask, 2026-12-12, as Kawaii's): "Descargando catálogo… N %", a bar and how
 * many titles are in, while the base imports (`state.importing`); the same with a moving bar while the Reload button's changes are
 * applied (`state.updating`, which has no percentage). `[]` when neither: it goes once the catalog is in.
 */
export const importingRows = (state, { compact = false, slim = false } = {}) => {
  const importing = !!(state && state.importing), updating = !importing && !!(state && state.updating);
  if (!importing && !updating) return [];
  const pct = pctOf(state.importPct);
  const total = Number(state.importTotal) || 0;
  const done = Math.min(total, Number(state.importTitles) || 0);
  const head = importing ? [`Descargando catálogo… ${pct} %`, `Downloading catalog… ${pct} %`] : ["Descargando catálogo…", "Downloading catalog…"];
  // slim (La cartelera): one thin line
  if (slim) {
    return [{ type: "Row", key: "importing", gap: 8, crossAxisAlignment: "center", children: [
      { type: "Text", key: "importingText", style: "caption", color: "muted", text: head[0], textEn: head[1] },
      { type: "LinearProgressIndicator", key: "importingBar", flex: 1, ...(importing ? { value: pct / 100 } : {}) },
    ] }];
  }
  const text = { type: "Text", key: "importingText", style: "label", bold: true, flex: 1, text: head[0], textEn: head[1] };
  // compact (the TV's, pinned beside the head): no icon and no hint, so it stays clear of the rows
  return [{ type: "Card", key: "importing", variant: "filled", children: [{ type: "Column", key: "importingIn", padding: compact ? 12 : 16, gap: 8, children: [
    compact ? { ...text, flex: undefined } : { type: "Row", key: "importingHead", gap: 8, crossAxisAlignment: "center", children: [
      { type: "Icon", key: "importingIcon", name: "download", color: "primary" }, text,
    ] },
    { type: "LinearProgressIndicator", key: "importingBar", ...(importing ? { value: pct / 100 } : {}) },
    ...(importing && total ? [{ type: "Text", key: "importingCount", style: "label",
      text: `${thousands(done, ".")} de ${thousands(total, ".")} títulos`, textEn: `${thousands(done, ",")} of ${thousands(total, ",")} titles` }] : []),
    ...(compact ? [] : [{ type: "Text", key: "importingHint", style: "caption", color: "muted",
      text: "Puedes ir viendo el contenido mientras termina de descargarse.", textEn: "You can start watching while it finishes downloading." }]),
  ] }] }];
};

/** The home screen for [ctx] from [data] (or null while it is not in). `section` / `kind` let the sections reuse it. */
export function homeView(ctx, data, { section = "home", kind } = {}) {
  const c = caps(ctx);
  const state = (ctx && ctx.state) || {};
  // A padding is on Kino's spacing scale (at most 48 dp): the rows clear a side inset of up to 48 dp, with the 16 dp margin only up
  // to 32 (more than 48 dp is not a cutout any phone reports; the hero's text is positioned, so it clears whatever the inset is).
  const side = { top: 0, bottom: 0, start: sp(16 + c.insets.left), end: sp(16 + c.insets.right) };
  // cartelera.json.gz (the phone's Inicio) is asked for by the load timer too, once per screen, when the copy is old or missing
  const inicio = section === "home" && !(ctx && ctx.device === "tv");
  const car = inicio ? readCartelera() : null;
  const ask = inicio && !state.carTried && !state.homeFailed && carteleraStale();
  const slides = data && !car ? heroSlides(data, kind) : [];
  const failed = !data && state.homeFailed === true;
  const head = slides.length ? heroView(ctx, slides) : data || failed ? { type: "Spacer", key: "heroGap", h: snap(c.insets.top + 56) } : heroSkeleton();
  const rows = [...(section === "home" && data && askPin(ctx) ? [pinInvite()] : []), ...importingRows(state), ...(data ? homeRows(data, kind)
    : failed ? [{ type: "MaterialBanner", key: "loadFailed", role: "error", text: "No pudimos cargar el catálogo.", textEn: "We could not load the catalog.",
      action: { label: "Reintentar", labelEn: "Retry", onTap: HOME_RETRY } }]
      : [railSkeleton(1), railSkeleton(2)])];
  const body = { type: "SingleChildScrollView", key: "home-scroll", ...(c.immersive || (ctx && ctx.device === "tv") ? { positioned: { top: 0, left: 0, right: 0, bottom: 0 } } : { flex: 1 }), children: [
    head,
    { type: "Column", key: "homeRows", gap: 24, padding: side, crossAxisAlignment: "stretch", children: rows },
    { type: "Spacer", key: "homeEnd", h: snap(c.insets.bottom + 16) },
  ] };
  const root = sectionRoot(state, section, (!data && !failed) || ask);
  if (!car) return shell(ctx, { section, body, root, inset: false });
  const notes = [...importingRows(state, { slim: true }), ...(data && askPin(ctx) && !ask ? [pinRow()] : [])];
  const tail = data ? [] : failed ? rows.slice(-1) : [railSkeleton(1)];
  return shell(ctx, { section, body: carteleraBody(ctx, car, data, { notes, tail }), root, inset: false, bare: true });
}
