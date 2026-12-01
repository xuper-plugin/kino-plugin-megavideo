// The Explorar screen: filters, their options, the match rules, the order and the tree. Pure: no `kino` (plugin.js reads the
// lists and the catalog and holds the results).
//
// Filter state (in the screen's state, `ex`): { k: "all" | "m" | "s", c: category, g: genre, y: year or decade, l: L | E | S,
// v: 1 = only verified, o: "new" | "year" | "az", n: how many results are shown }. "" is "any".
import { CATS, DECADES, recentYears, decadeOf, yearNum, genresOf } from "./catalog/lists.js";
import { nameOf, isCode, isCat } from "./genres.js";
import { shell } from "./ui/shell.js";
import { importingRows } from "./ui/home.js";

export const PAGE_N = 60; // results per page ("Más" adds this many)
export const EX_MAX = 500; // the most Kino draws and keeps in a grid (its MAX_LIST_ITEMS): the list never grows past it
export const DEFAULT = { k: "all", c: 0, g: 0, y: "", l: "", v: 0, o: "new", n: PAGE_N };

const KINDS = ["all", "m", "s"];
const ORDERS = ["new", "year", "az"];

/** A filter state read from whatever the screen state holds: every field valid, the rest the default. */
export function exOf(raw, genres = [], now = Date.now()) {
  const r = raw && typeof raw === "object" ? raw : {};
  const years = [...recentYears(now).map(String), ...DECADES];
  return {
    k: KINDS.includes(r.k) ? r.k : "all",
    c: isCat(Number(r.c)) ? Number(r.c) : 0,
    g: isCode(Number(r.g)) && !isCat(Number(r.g)) && (genres.length === 0 || genres.includes(Number(r.g))) ? Number(r.g) : 0,
    y: years.includes(String(r.y)) ? String(r.y) : "",
    l: ["L", "E", "S"].includes(r.l) ? r.l : "",
    v: r.v ? 1 : 0,
    o: ORDERS.includes(r.o) ? r.o : "new",
    n: Math.max(PAGE_N, Math.min(EX_MAX, Math.trunc(Number(r.n)) || PAGE_N)),
  };
}

/** What the results depend on (not how many are shown). */
export const sigOf = (ex) => JSON.stringify([ex.k, ex.c, ex.g, ex.y, ex.l, ex.v, ex.o]);
/** True when no filter is set (the order does not filter). */
export const isOpen = (ex) => !ex.c && !ex.g && !ex.y && !ex.l && !ex.v;

/** Does a title record (`m`: k, y, g, l, ok) pass the filters? */
export function matches(m, ex) {
  if (ex.k !== "all" && m.k !== ex.k) return false;
  const names = genresOf(m.g);
  if (ex.c && !names.includes(ex.c)) return false;
  if (ex.g && !names.includes(ex.g)) return false;
  if (ex.y) {
    const n = yearNum(m.y);
    if (!n || (/^\d{4}$/.test(ex.y) ? n !== Number(ex.y) : decadeOf(n) !== ex.y)) return false;
  }
  if (ex.l && !(typeof m.l === "string" && m.l.includes(ex.l))) return false;
  if (ex.v && !m.ok) return false;
  return true;
}

const idNum = (m) => Number(m.i) || 0;
/** Sorts records: "new" the verified first then the newest (highest id); "year" newest year first; "az" by name. */
export function sorted(list, o) {
  const byNew = (a, b) => idNum(b) - idNum(a);
  const cmp = o === "az" ? (a, b) => String(a.t).localeCompare(String(b.t), "es", { sensitivity: "base" }) || byNew(a, b)
    : o === "year" ? (a, b) => yearNum(b.y) - yearNum(a.y) || byNew(a, b)
      : (a, b) => (b.ok ? 1 : 0) - (a.ok ? 1 : 0) || byNew(a, b);
  return [...list].sort(cmp);
}

// ---- the tree ----

const TX = {
  title: ["Explorar", "Explore"],
  kind: ["Tipo", "Type"], all: ["Todo", "All"], movies: ["Películas", "Movies"], series: ["Series", "Series"],
  cat: ["Categoría", "Category"], genre: ["Género", "Genre"], year: ["Año", "Year"], lang: ["Idioma", "Language"],
  ok: ["Solo verificados", "Verified only"], order: ["Orden", "Order"], clear: ["Limpiar filtros", "Clear filters"],
  newest: ["Más nuevos", "Newest"], byYear: ["Año", "Year"], az: ["A-Z", "A-Z"], older: ["Anteriores", "Older"],
  L: ["Latino", "Latin American"], E: ["Castellano", "Castilian"], S: ["Subtitulado", "Subtitled"],
  back: ["Atrás", "Back"],
  empty: ["Ningún título con estos filtros.", "No title matches these filters."], loading: ["Buscando…", "Searching…"],
};
const T = (k) => ({ text: TX[k][0], textEn: TX[k][1] });
const L = (k, n = "labelText") => ({ [n]: TX[k][0], [n + "En"]: TX[k][1] });
const opt = (value, k, label) => ({ value, label: label || TX[k][0], labelEn: label || TX[k][1] });
const named = (code) => ({ value: String(code), label: nameOf(code, true), labelEn: nameOf(code, false) });
export const countText = (n, es) => (n > EX_MAX ? (es ? `más de ${EX_MAX} títulos` : `${EX_MAX}+ titles`) : es ? `${n} ${n === 1 ? "título" : "títulos"}` : `${n} ${n === 1 ? "title" : "titles"}`);

/**
 * The Explorar page. `ex`: the filters; `genres`: names for the Género list; `items`: the cards shown (null while the results
 * are loading); `total`: how many titles pass. With a screen context `ctx` the page sits in the Cine shell (src/ui/shell.js: the pill or
 * the top nav, Kino's own Close), else it has a bar of its own.
 */
export function exploreTree({ ex, genres, items, total, now = Date.now(), ctx }) {
  const dd = (key, label, k, options, value) => ({ type: "DropdownButton", key, ...L(label), options: [opt("all", "all"), ...options], value: value || "all", onChanged: key, flex: 1 });
  const years = [...recentYears(now).map((y) => opt(String(y), "", String(y))), ...DECADES.map((d) => (d === "older" ? opt(d, "older") : opt(d, "", d)))];
  const filters = {
    type: "Column", key: "exFilters", padding: { compact: 8, expanded: 16 }, gap: 8, children: [
      { type: "Chips", key: "exKind", options: [opt("all", "all"), opt("m", "movies"), opt("s", "series")], value: ex.k, onChanged: "exKind" },
      { type: "Row", key: "exRow1", gap: 8, children: [
        dd("exCat", "cat", "", CATS.map(named), ex.c ? String(ex.c) : ""),
        dd("exGenre", "genre", "", genres.map(named), ex.g ? String(ex.g) : ""),
      ] },
      { type: "Row", key: "exRow2", gap: 8, children: [
        dd("exYear", "year", "", years, ex.y),
        { type: "DropdownButton", key: "exLang", ...L("lang"), options: [opt("all", "all"), opt("L", "L"), opt("E", "E"), opt("S", "S")], value: ex.l || "all", onChanged: "exLang", flex: 1 },
      ] },
      { type: "Row", key: "exRow3", gap: 8, crossAxisAlignment: "center", children: [
        { type: "Switch", key: "exOk", ...L("ok"), value: !!ex.v, onChanged: "exOk", flex: 1 },
        { type: "DropdownButton", key: "exOrder", ...L("order"), options: [opt("new", "newest"), opt("year", "byYear"), opt("az", "az")], value: ex.o, onChanged: "exOrder", flex: 1 },
      ] },
      { type: "Row", key: "exRow4", gap: 8, crossAxisAlignment: "center", children: [
        { type: "Text", key: "exCount", style: "label", text: items ? countText(total, true) : TX.loading[0], textEn: items ? countText(total, false) : TX.loading[1], flex: 1 },
        { type: "TextButton", key: "exClear", ...L("clear"), onPressed: "exClear" },
      ] },
    ],
  };
  const shown = items ? items.slice(0, ex.n) : [];
  const body = !items ? { type: "Column", key: "exWait", mainAxisAlignment: "center", children: [{ type: "Text", key: "exWaitText", ...T("loading"), color: "muted" }], flex: 1 }
    : shown.length === 0 ? { type: "Text", key: "exNone", ...T("empty"), color: "muted", padding: 16 }
      : { type: "titleGrid", key: "exGrid", items: shown, flex: 1, onEndReached: { event: "exMore" }, done: shown.length >= Math.min(total, EX_MAX) };
  const every = items ? [] : [{ ms: 1000, event: "exLoad" }];
  if (ctx) return shell(ctx, { section: "explore", body: [...importingRows(ctx.state), filters, body], root: every.length ? { every } : {}, leading: "back" });
  return {
    type: "Scaffold",
    appBar: { type: "AppBar", mergeWithKinoBar: true, dense: true, divider: false,
      leading: { type: "IconButton", key: "exBack", icon: "arrow_back", ...L("back", "labelText"), onPressed: "back" },
      title: { type: "Text", key: "exTitle", style: "h4", maxLines: 1, ...T("title") } },
    body: { type: "Column", key: "exPage", children: [filters, body] },
    ...(items ? {} : { every: [{ ms: 1000, event: "exLoad" }] }),
  };
}
