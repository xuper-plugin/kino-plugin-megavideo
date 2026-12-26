// The Cine frame every catalog screen sits in (owner's choice, 2026-12-01): the plugin's own bar-less look when Kino can draw
// it (`caps` has "immersive"), a merged bar when it cannot.
//   phone, immersive  full screen: a floating pill "MEGAVIDEO ▾" top-left opens the menu, Search top-right LEFT of Kino's own
//                     floating Close (the plugin never draws a Close here), both clear of the insets.
//   phone, degraded   one AppBar merged into Kino's (Close as the leading, the wordmark, a menu button and Search).
//   tv                a top text nav (MEGAVIDEO · Inicio · Películas · Series · Anime · Doramas · Explorar · Buscar · Más);
//                     immersive (nav over the body, Kino's Close last in focus) or under Kino's bar.
// The body is whatever the section draws; the sections themselves are state.section (see SECTIONS / navSection).
import { caps } from "./caps.js";
import { wordmark, scrimTop, WORDMARK_ASPECT } from "./brand.js";
import { nameOf } from "../genres.js";
import { status } from "../catalog/sync.js";

const PILL_TOP = 8; // dp under the status bar
const PILL_H = 48; // on Kino's size scale; the logo icon (40) and the wordmark (24) fit in it
const SEARCH_RIGHT = 56; // dp from the edge (past the insets): Kino's 40 dp Close sits at the corner, Search to its left
const TV_RIGHT = 96; // the nav stops short of Kino's Close
const SIZES = [16, 24, 32, 40, 48, 64, 80, 96, 120, 160, 200, 240, 320, 400, 480, 560, 640]; // Kino's size scale (a `h` off it is dropped)
const SPACES = [0, 4, 8, 12, 16, 24, 32, 48]; // Kino's spacing scale (a padding or gap off it is dropped)
/** The smallest size of Kino's scale that is at least `n` dp (for `h`, `w`, a Spacer). */
export const snap = (n) => SIZES.find((x) => x >= n) || SIZES[SIZES.length - 1];
/** The smallest step of Kino's spacing scale that is at least `n` dp (for a padding or a gap). */
export const sp = (n) => { const v = SPACES.find((x) => x >= n); return v === undefined ? SPACES[SPACES.length - 1] : v; };

/** The menu's destinations, in order; `id` is the section (state.section) and the event is "nav." + id. */
export const SECTIONS = [
  { id: "home", label: "Inicio", labelEn: "Home" },
  { id: "kind.m", label: "Películas", labelEn: "Movies" },
  { id: "kind.s", label: "Series", labelEn: "Series" },
  ...[1, 2, 3, 4, 5].map((c) => ({ id: "cat." + c, label: nameOf(c, true), labelEn: nameOf(c, false) })),
  { id: "explore", label: "Explorar", labelEn: "Explore" },
  { id: "seen", label: "Seguir viendo", labelEn: "Continue watching" },
];
const NAV_RE = /^nav\.(home|explore|menu|seen|cat\.[1-5]|kind\.[ms])$/;
/** The section a "nav.<section>" event names, or null for any other event. */
export const navSection = (name) => { const m = typeof name === "string" ? NAV_RE.exec(name) : null; return m ? m[1] : null; };

/** Whether [id] is a section a screen can be on: the menu's destinations and the menu (Explorar is a route of its own). */
export const isSection = (id) => id === "menu" || (id !== "explore" && SECTIONS.some((s) => s.id === id));

/**
 * Kino's search: with `searchHere` (additive in apiVersion 35) `go.search` with an empty `q` opens it narrowed to this plugin with an
 * empty box; an older Kino drops an empty `q`, so it gets Kino's plain search screen.
 */
export const searchGo = (c) => {
  let ready = true;
  try { ready = status().ready; } catch { /* no kino (a bare unit test of the frame): search as usual */ }
  if (!ready) return "searchWait"; // the catalog is not whole: search() answers nothing, the event says so in a toast
  return c.searchHere ? { go: { search: { q: "" } } } : { go: { searchScreen: true } };
};
const twin = (es, en, k = "labelText") => ({ [k]: es, [k + "En"]: en });
const mark = (h) => ({ type: "Image", key: "wordmark", url: wordmark(), aspect: WORDMARK_ASPECT, fit: "contain", h, alt: "MegaVideo", altEn: "MegaVideo" });
const iconButton = (key, icon, es, en, onPressed) => ({ type: "IconButton", key, icon, ...twin(es, en), ...twin(es, en, "tooltip"), onPressed });

/** The phone's floating menu pill: wordmark and a chevron on a rounded surface, one press opens the menu. */
function pill(top, left) {
  return { type: "Row", key: "menuPill", gap: 4, crossAxisAlignment: "center", padding: { top: 0, bottom: 0, start: 12, end: 8 }, h: PILL_H,
    radius: "full", background: "surface", onTap: "nav.menu", ...twin("Menú", "Menu", "tooltip"),
    positioned: { top, left },
    children: [mark(24), { type: "Icon", key: "pillChevron", name: "expand_more" }] };
}

/** The phone's Search: a round 40 dp holder (positioned) around the button, left of Kino's Close. */
function searchHolder(top, right, SEARCH) {
  return { type: "Stack", key: "searchHolder", w: PILL_H, h: PILL_H, radius: "full", background: "surface", positioned: { top, right },
    children: [iconButton("searchButton", "search", "Buscar", "Search", SEARCH)] };
}

/** Reload: asks for the catalog's changes now (instead of when the index's next read comes) and applies them with the screen's catch-up ticks. */
const refreshButton = () => iconButton("refreshButton", "refresh", "Recargar", "Reload", "refreshCatalog");
function refreshHolder(top, right) {
  return { type: "Stack", key: "refreshHolder", w: PILL_H, h: PILL_H, radius: "full", background: "surface", positioned: { top, right },
    children: [refreshButton()] };
}

/** The TV's top text nav; the active section is `selected`. "Más" opens the menu with the rest. */
function tvNav(section, SEARCH) {
  const s = (id) => SECTIONS.find((x) => x.id === id);
  const tab = (id) => ({ value: id, ...twin(s(id).label, s(id).labelEn, "label") });
  const tabs = ["home", "kind.m", "kind.s", "cat.1", "cat.2", "explore"].map(tab).concat({ value: "menu", label: "Más", labelEn: "More" });
  // a section with no tab (e.g. "seen") sends no `value`: Kino then marks the first tab
  const value = tabs.some((t) => t.value === section) ? { value: section } : {};
  return { type: "Row", key: "tvNav", gap: 8, crossAxisAlignment: "center", children: [
    { ...mark(32), key: "tvWordmark" },
    { type: "tabs", key: "tvTabs", flex: 1, divider: false, onChange: "nav", tabs, ...value },
    iconButton("nav-search", "search", "Buscar", "Search", SEARCH),
    iconButton("nav-refresh", "refresh", "Recargar", "Reload", "refreshCatalog"),
  ] };
}

/**
 * The frame around `body` (a node or a list of nodes) for [section]. `root` adds fields to the root Scaffold (timers, onBack).
 * `inset: false` lets the body run under the floating controls (a hero that goes edge to edge): its nodes are then direct children
 * of the frame's Stack (one level less, and the caller positions them: `positioned`); the default pads the top so the first row
 * clears the pill, Search and the status bar. `back`: nodes drawn behind the body (the TV's backdrop and scrims, which need the
 * Stack): a TV with `inset: false` draws the Stack frame even without immersive (Kino's own bar stays above it).
 * `leading`: what the degraded phone bar's arrow does: a pushed page passes its own ("back"), else it is what the system Back does
 * (the root's `onBack`), else it leaves the screen. `bare`: a phone body that draws its own bar (no floating controls; the
 * degraded bar keeps only search and the menu).
 */
export function shell(ctx, { section = "home", body, root = {}, inset = true, back = [], leading, bare = false } = {}) {
  const c = caps(ctx);
  const SEARCH = searchGo(c);
  const tv = ctx && ctx.device === "tv";
  const nodes = Array.isArray(body) ? body : [body];
  const { insets } = c;
  const top = insets.top + PILL_TOP;
  const fill = { top: 0, left: 0, right: 0, bottom: 0 };

  if (c.immersive || (tv && !inset)) {
    const head = tv ? PILL_TOP + 56 : top + PILL_H + PILL_TOP;
    const content = inset ? [{ type: "Column", key: "cineBody", positioned: fill, children: [
      { type: "Spacer", key: "cineTop", h: snap(head) },
      { type: "Column", key: "cineContent", flex: 1, padding: { start: sp(insets.left), end: sp(insets.right), bottom: sp(insets.bottom) }, children: nodes }] }] : nodes;
    const floating = tv
      ? [{ ...tvNav(section, SEARCH), positioned: { top: PILL_TOP + insets.top, left: 48 + insets.left, right: TV_RIGHT + insets.right } }]
      : bare ? [] : [pill(top, insets.left + 12), refreshHolder(top, insets.right + SEARCH_RIGHT + PILL_H + 8), searchHolder(top, insets.right + SEARCH_RIGHT, SEARCH)];
    // TV: a ramp over the backdrop behind the nav so its tabs read over a light picture; under the body (the head's title stays clear)
    const topScrim = tv ? [{ type: "Image", key: "tvScrimTop", url: scrimTop(), fit: "cover", alt: "", altEn: "", h: snap(140 + insets.top), positioned: { top: 0, left: 0, right: 0, height: snap(140 + insets.top) } }] : [];
    return { type: "Scaffold", ...(c.immersive ? { immersive: true } : {}), ...root, body: { type: "Stack", key: "cine", children: [...back, ...topScrim, ...content, ...floating] } };
  }

  if (tv) {
    return { type: "Scaffold", ...root, body: { type: "Column", key: "cine", children: [tvNav(section, SEARCH), { type: "Column", key: "cineContent", flex: 1, children: nodes }] } };
  }
  const appBar = { type: "AppBar", mergeWithKinoBar: true, dense: true, divider: false,
    leading: { type: "IconButton", key: "close", icon: "arrow_back", ...twin("Atrás", "Back"), onPressed: leading || root.onBack || { go: { close: true } } },
    title: mark(32),
    actions: bare ? [iconButton("searchButton", "search", "Buscar", "Search", SEARCH), iconButton("menuButton", "more_vert", "Menú", "Menu", "nav.menu")]
      : [iconButton("menuButton", "list", "Menú", "Menu", "nav.menu"), refreshButton(), iconButton("searchButton", "search", "Buscar", "Search", SEARCH),
        iconButton("settingsButton", "settings", "Ajustes", "Settings", "openSettings")] };
  return { type: "Scaffold", ...root, appBar, body: { type: "Column", key: "cine", children: nodes } };
}
