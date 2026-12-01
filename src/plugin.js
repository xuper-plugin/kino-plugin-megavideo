// @ts-check
/// <reference path="../kino.d.ts" />
// MegaVideo: a Kino plugin whose catalog lives in this repository's "catalog" release (index.json, the base parts and the
// chunks of changes; the format is in README.md). The catalog is kept in kino.catalog by src/catalog/sync.js.
//
// Refs:  m:<id>  a movie        s:<id>  a series        e:<id>:<season>:<episode>  one episode
//        c:m:<id>:<h>  or  c:e:<id>:<season>:<episode>:<h>   one copy (h = a short hash of its URL) as an alternative
//        browse:recent | browse:recentTv | browse:genre:<name> (both kinds) | browse:genre:m:<name> | browse:genre:s:<name>
//        (one kind: a movies or series tab's row, or a category's Películas / Series) | browse:genre:c:<Category>:<name> (a
//        genre inside a category tab)
// Docs: https://kinotvapp.github.io/kino-plugins/

import { ensureFresh, step, status, markRefreshDue } from "./catalog/sync.js";
import { FILE_TIMEOUT_MS } from "./catalog/release.js";
import { CATS, kindKey, merge, pick } from "./catalog/lists.js";
import { isCat, isCode, nameOf, codesOf, codeOfName } from "./genres.js";
import { exOf, matches, sorted, exploreTree, DEFAULT as EX_DEFAULT } from "./explore.js";
import { makeStandardScreen } from "./std/index.js";
import { supportNode, RESOLVER_REPO } from "./std/view.js";
import { LOGO, LOGO_ASPECT } from "./logo.js";
import { shell, menuBody, navSection } from "./ui/shell.js";

// ---- texts ----

const T = {
  es: {
    recent: "Películas agregadas a MegaVideo",
    recentTv: "Series agregadas a MegaVideo",
    episode: "Episodio",
    noStreams: "Este título no tiene una copia que cargue ahora.",
    needResolver: "Para reproducir, abre MegaVideo desde el menú e instala el motor de reproducción que te pedirá.",
    notFound: "No encontramos ese título.",
    tabMovies: "Películas",
    tabSeries: "Series",
    catMovies: "Películas",
    catSeries: "Series",
    gateIntro: "Películas y series de muchas fuentes en un solo catálogo.",
    preparing: (pct) => `Preparando el catálogo… ${pct} %`,
    preparingStart: "Preparando el catálogo…",
    importing: (pct) => `Importando catálogo… ${pct} %`,
    retryLabel: "Reintentar",
    prepareFailed: "No se pudo preparar el catálogo; reintenta",
    setupMissing: "Catálogo sin preparar",
    setupFailed: "No pudimos preparar el catálogo. Revisa tu conexión e inténtalo de nuevo.",
    noSpace: "Libera espacio: MegaVideo necesita unos 500 MB libres",
    status: (m, s) => `${m} películas, ${s} series`,
    lang: { E: "Castellano", L: "Latino", S: "Subtitulado", O: "Original", "?": "Desconocido" },
  },
  en: {
    recent: "Movies added to MegaVideo",
    recentTv: "Series added to MegaVideo",
    episode: "Episode",
    noStreams: "This title has no copy that loads right now.",
    needResolver: "To play, open MegaVideo from the menu and install the playback engine it asks for.",
    notFound: "We could not find that title.",
    tabMovies: "Movies",
    tabSeries: "Series",
    catMovies: "Movies",
    catSeries: "Series",
    gateIntro: "Movies and series from many sources in a single catalog.",
    preparing: (pct) => `Preparing the catalog… ${pct} %`,
    preparingStart: "Preparing the catalog…",
    importing: (pct) => `Importing catalog… ${pct} %`,
    retryLabel: "Retry",
    prepareFailed: "The catalog could not be prepared; try again",
    setupMissing: "Catalog not prepared",
    setupFailed: "We could not prepare the catalog. Check your connection and try again.",
    noSpace: "Free up space: MegaVideo needs about 500 MB free",
    status: (m, s) => `${m} movies, ${s} series`,
    lang: { E: "Spanish (Spain)", L: "Latin American Spanish", S: "Subtitled", O: "Original", "?": "Unknown" },
  },
};
const isEs = () => !/^en/i.test(String(kino.lang || ""));
const t = (k) => (isEs() ? T.es : T.en)[k];

function cfg(key, fallback) {
  try {
    const v = kino.config.get(key);
    return v === null || v === undefined || v === "" ? fallback : v;
  } catch { return fallback; }
}

// ---- the catalog ----

const PAGE = 20;
const HOME_GENRES = 8;
const MIN_GENRE = 3; // a genre row needs at least this many titles
const MIN_KIND_GENRE = 2; // ... in a movies or series tab (its kind alone)
const GET_BATCH = 500; // kino.catalog.get's most ids per call
const SEARCH_PAGE = 100;
const SEARCH_PAGES = 3;
const MAX_TRIES = 6; // copies tried per play
const TRY_BUDGET_MS = 10000; // resolve has 20 s: an attempt that starts just under this can take 10 s more, so no new copy is tried after it
const REFRESH_BEFORE_MS = 13000; // resolve reads the index again only this early (with REFRESH_INDEX_MS at most); later it marks it due
const REFRESH_INDEX_MS = 4000;
const MAX_HOME_ROWS = 20;
const HOME_ROW = 12; // titles in a row
const MIN_OK = 6; // a row with fewer verified titles is completed with the newest of the rest
const SLIDES = 8; // slides asked of std (it shows as many as its MAX_SLIDES allows)
const SLIDE_CANDIDATES = 24; // of each kind (ok, then the rest) read to find the slides with a backdrop
const FAILED_KEY = "noCopy"; // [[title id, when]] the titles whose copies all failed on this phone
const FAILED_DAYS = 7;
const FAILED_MAX = 500;
const TRIED_MAX = 12; // copies named in the error of a play that failed
const GENRE_SCAN = 60; // genre ids read at a time when a tab's "Ver todo" keeps one kind
const GENRE_SCANS = 10; // reads at most per page (a page may come short; its cursor goes on)

function stored(name, fallback) {
  try { const v = kino.storage.get(name); return v ? JSON.parse(v) : fallback; } catch { return fallback; }
}

/** The titles whose copies all failed here lately, as a Set of ids (the ones older than FAILED_DAYS are forgotten). */
function failedList() {
  const l = stored(FAILED_KEY, []);
  const from = Date.now() - FAILED_DAYS * 86400000;
  return Array.isArray(l) ? l.filter((x) => Array.isArray(x) && Number(x[1]) > from) : [];
}
const hiddenSet = () => new Set(failedList().map((x) => String(x[0])));
function noteFailed(id) {
  try {
    const l = failedList().filter((x) => String(x[0]) !== id);
    l.push([id, Date.now()]);
    l.sort((a, b) => Number(b[1]) - Number(a[1]));
    kino.storage.set(FAILED_KEY, JSON.stringify(l.slice(0, FAILED_MAX)));
  } catch { /* storage refused: the title just shows again */ }
}
function forgetFailed(id) {
  try {
    const l = failedList();
    if (l.some((x) => String(x[0]) === id)) kino.storage.set(FAILED_KEY, JSON.stringify(l.filter((x) => String(x[0]) !== id)));
  } catch { /* no storage */ }
}

/** A bucket of lists.js: [okIds, restIds]; an install that has none of its own (older) uses the plain list as its rest. */
const bucketOf = (B, key) => (Array.isArray(B[key]) && B[key].length === 2 ? B[key] : [[], []]);
function recentBucket(B, kind) {
  if (Array.isArray(B[kind])) return bucketOf(B, kind);
  return [[], stored(kind === "s" ? "recentS" : "recentM", []).slice(0, 300)];
}
const unique = (ids) => [...new Set(ids)];

/** kino.catalog.get for any number of ids (at most GET_BATCH per call). */
async function getAll(ids) {
  const out = [];
  for (let at = 0; at < ids.length; at += GET_BATCH) out.push(...(await kino.catalog.get(ids.slice(at, at + GET_BATCH))));
  return out;
}

/** Title records ("t:<id>" data plus `i`) for some ids, in the order asked; the ones the catalog lacks are left out. */
async function titles(ids) {
  const out = new Map();
  for (const it of await getAll(ids.map((i) => "t:" + i))) if (it && it.data && /^t:[^:]+$/.test(it.id)) out.set(it.id.slice(2), { ...it.data, i: it.id.slice(2) });
  return ids.map((i) => out.get(String(i))).filter(Boolean);
}

const num = (x) => { const n = Number(x); return Number.isFinite(n) ? n : undefined; };
const yearOf = (y) => { const n = num(y); return n !== undefined && n > 0 ? Math.trunc(n) : undefined; };
const idsOf = (m) => {
  const ids = {};
  const tm = num(m.tm);
  if (tm !== undefined && tm > 0) ids.tmdb = tm;
  if (/^tt\d{5,10}$/.test(String(m.im || ""))) ids.imdb = m.im;
  return ids;
};
/** A title's genre names in the language (its `g` is codes: genres.js). */
const genresOf = (m) => codesOf(m.g).map((c) => nameOf(c, isEs()));

/** A card from a title record. */
function card(m) {
  const tv = m.k === "s";
  return {
    id: (tv ? "s" : "m") + m.i,
    ref: (tv ? "s:" : "m:") + m.i,
    title: m.t,
    kind: /** @type {"movie" | "series"} */ (tv ? "series" : "movie"),
    year: yearOf(m.y),
    poster: m.p,
    backdrop: m.b,
    ids: idsOf(m),
  };
}

const cards = async (ids) => (await titles(ids)).map(card);

// ---- rows: what the tabs and Kino's home draw ----


// ---- the curated rows (index.home, kept by sync): Tendencias, Nuevos capítulos, Estrenos, Las más vistas ----

const HOME_ROW_NAMES = {
  1: ["Tendencias", "Trending"], 2: ["Películas en tendencia", "Trending movies"], 3: ["Series en tendencia", "Trending series"],
  4: ["Nuevos capítulos este mes", "New episodes this month"], 5: ["Estrenos", "New releases"], 6: ["Series estrenadas este mes", "Series premiering this month"],
  7: ["Las más vistas: películas", "Most watched: movies"], 8: ["Las más vistas: series", "Most watched: series"],
};
const HOME_ROW_KIND = { 2: "m", 5: "m", 7: "m", 3: "s", 4: "s", 6: "s", 8: "s" }; // row 1 mixes both
const MIN_CURATED = 4; // a curated row needs this many titles that can be shown

const curatedRows = () => { const h = stored("home", null); return h && Array.isArray(h.rows) ? h.rows.filter((x) => x && HOME_ROW_NAMES[x.r] && Array.isArray(x.ids)) : []; };

/**
 * The curated rows as specs, first on Home and on the movies / series tabs. `kind` ("m" | "s"): a tab's, which keeps the
 * rows of that kind and the kind's titles of the mixed one; none: Kino's home, everything. A row shows only titles that are
 * imported and not hidden, and only when there are MIN_CURATED of them (dress checks that once it has read the titles).
 */
function curatedSpecs(hidden, kind) {
  const specs = [];
  for (const { r, ids } of curatedRows()) {
    if (kind && HOME_ROW_KIND[r] && HOME_ROW_KIND[r] !== kind) continue;
    const [es, en] = HOME_ROW_NAMES[r];
    specs.push({ id: "home." + r, title: es, titleEn: en, ref: `browse:h:${kind || "a"}:${r}`, ids: ids.map(String).filter((i) => !hidden.has(i)), only: kind || "", min: MIN_CURATED });
  }
  return specs;
}

// ---- "Seguir viendo": the plugin's own history (no library permission) ----

const SEEN_KEY = "seen1"; // [{ id, kind: "m" | "s", s?, e?, at }]: what played, newest first, a series by its latest episode
const SEEN_MAX = 40;
const seenList = () => { const l = stored(SEEN_KEY, []); return Array.isArray(l) ? l.filter((x) => x && typeof x.id === "string") : []; };

/** A play that gave a stream: the title goes first (a series with the episode that played; Kino may preload the next one). */
function noteSeen(p) {
  try {
    const [s, e] = p.kind === "s" ? p.key.split(".").map(Number) : [];
    const entry = { id: p.id, kind: p.kind, ...(p.kind === "s" && Number.isFinite(s) && Number.isFinite(e) ? { s, e } : {}), at: Date.now() };
    kino.storage.set(SEEN_KEY, JSON.stringify([entry, ...seenList().filter((x) => x.id !== p.id)].slice(0, SEEN_MAX)));
  } catch { /* storage refused: the row just misses it */ }
}

/** The "Seguir viendo" row's spec: the titles of `kind` (a tab's) and of `cats` (a category tab's), a series with its episode as a badge. */
function seenSpec(hidden, kind, cats) {
  const list = seenList().filter((x) => !hidden.has(x.id));
  const badges = {};
  for (const x of list) if (x.kind === "s" && x.s != null && x.e != null) badges[x.id] = (isEs() ? "T" : "S") + `${x.s} · E${x.e}`;
  return { id: "seen", title: "Seguir viendo", titleEn: "Continue watching", ids: list.map((x) => x.id), only: kind || "", has: cats || null, min: 1, badges };
}

/** A row's ids, of a bucket: the ok ones first, completed with the newest when there are few; never a title that failed here. */
const rowIds = (bucket, hidden) => pick(bucket, hidden, HOME_ROW, MIN_OK);

/** The genre codes (after `prefix`) of the buckets, the most populated first, with at least `min` titles. */
function genreNames(B, prefix, min = MIN_GENRE) {
  const size = (code) => { const [o, r] = bucketOf(B, prefix + code); return o.length + r.length; };
  const codes = [];
  for (const k of Object.keys(B)) if (k.startsWith(prefix) && isCode(Number(k.slice(prefix.length)))) codes.push(Number(k.slice(prefix.length)));
  return [...new Set(codes)].map((code) => ({ code, n: size(code) })).filter((x) => x.n >= min)
    .sort((x, y) => y.n - x.n || x.code - y.code).map((x) => x.code);
}
const genreSpec = (code, ref, ids) => ({ id: "genre." + code, title: nameOf(code, true), titleEn: nameOf(code, false), ref, ids });

/**
 * Rows from specs { id, title, titleEn, ref, ids } and the slides from candidate ids (ok first, then the newest): every title
 * is read once. Slides: the first SLIDES candidates with a backdrop.
 */
async function dress(specs, candidates = []) {
  const all = unique([...specs.flatMap((r) => r.ids), ...candidates]);
  const byId = new Map((await titles(all)).map((m) => [m.i, m]));
  const cardsOf = (ids) => ids.map((i) => byId.get(i)).filter(Boolean).map(card);
  const fits = (spec, i) => { const m = byId.get(i); return !!m && (!spec.only || m.k === spec.only) && (!spec.has || codesOf(m.g).some((c) => spec.has.includes(c))); };
  const rows = specs.map(({ ids, only, has, min, badges, ...r }) => {
    const spec = { only, has };
    const items = ids.filter((i) => fits(spec, i)).slice(0, HOME_ROW).map((i) => (badges && badges[i] ? { ...card(byId.get(i)), badges: [badges[i]] } : card(byId.get(i))));
    return { ...r, items, need: min || 1 };
  }).filter((r) => r.items.length >= r.need).map(({ need, ...r }) => r);
  // a title that left the catalog leaves the history too
  if (status().ready && specs.some((s) => s.id === "seen")) { // not while a base is coming in: the titles may just not be there yet
    const seen = seenList();
    const kept = seen.filter((x) => byId.has(x.id) || !specs.find((s) => s.id === "seen").ids.includes(x.id));
    if (kept.length !== seen.length) { try { kino.storage.set(SEEN_KEY, JSON.stringify(kept)); } catch { /* no storage */ } }
  }
  const slides = candidates.map((i) => byId.get(i)).filter((m) => m && m.b).slice(0, SLIDES).map(card);
  return { rows, slides };
}
/** The ids a slider reads: ok first, then the newest, hidden ones left out. */
function slideIds(bucket, hidden) {
  const [o, r] = bucket;
  const keep = (l) => (hidden ? l.filter((i) => !hidden.has(i)) : l).slice(0, SLIDE_CANDIDATES);
  return [...keep(o), ...keep(r)];
}

/** Kino's home: recent movies and series, a row per category, a row per genre (both kinds mixed), all ok first. */
export async function home() {
  const B = stored("buckets", {});
  const M = recentBucket(B, "m"), S = recentBucket(B, "s");
  if (!M[0].length && !M[1].length && !S[0].length && !S[1].length) return [];
  const hidden = hiddenSet();
  const specs = [
    seenSpec(hidden, "", null),
    ...curatedSpecs(hidden, null),
    { id: "recent", title: T.es.recent, titleEn: T.en.recent, ref: "browse:recent", ids: rowIds(M, hidden), genre: /** @type {"peliculas"} */ ("peliculas") },
    { id: "recentTv", title: T.es.recentTv, titleEn: T.en.recentTv, ref: "browse:recentTv", ids: rowIds(S, hidden), genre: /** @type {"series"} */ ("series") },
  ];
  for (const c of CATS) {
    const mix = merge(bucketOf(B, c + ":m"), bucketOf(B, c + ":s"));
    specs.push({ id: "cat." + c, title: nameOf(c, isEs()), ref: "browse:g:a:" + c, ids: rowIds(mix, hidden) });
  }
  const names = new Set([...genreNames(B, "m/"), ...genreNames(B, "s/")]);
  const mixed = (code) => merge(bucketOf(B, "m/" + code), bucketOf(B, "s/" + code));
  const ranked = [...names].map((code) => ({ code, n: mixed(code).flat().length })).filter((x) => x.n >= MIN_GENRE)
    .sort((x, y) => y.n - x.n || x.code - y.code).slice(0, HOME_GENRES);
  for (const { code } of ranked) specs.push({ ...genreSpec(code, "browse:g:a:" + code, rowIds(mixed(code), hidden)), title: nameOf(code, isEs()) });
  const { rows } = await dress(specs);
  // Kino keeps at most 20 rows (maxHomeRows); the specs are in priority order
  return rows.slice(0, MAX_HOME_ROWS).map(({ titleEn, ...r }) => (isEs() ? r : { ...r, title: titleEn || r.title }));
}

export async function section() {
  const rows = await home();
  // the hero is the first curated row's (trending), else the first row that is not the person's history
  const lead = rows.find((r) => r.id.startsWith("home.")) || rows.find((r) => r.id !== "seen");
  const first = lead && lead.items.find((i) => i.backdrop);
  return { rows, ...(first ? { hero: { title: first.title, image: first.backdrop } } : {}) };
}

/** A page of one kind ("m" or "s") from a mixed list of ids, from `from`; the cursor is the place in the list. */
async function kindPage(list, from, kind) {
  const items = [];
  let at = from;
  for (let scans = 0; at < list.length && items.length < PAGE && scans < GENRE_SCANS; scans++) {
    const slice = list.slice(at, at + GENRE_SCAN);
    const byId = new Map((await titles(slice)).map((m) => [m.i, m]));
    for (const id of slice) {
      at++;
      const m = byId.get(String(id));
      if (m && m.k === kind && items.push(card(m)) >= PAGE) break;
    }
  }
  return { items, next: at < list.length ? String(at) : undefined };
}

/** Where a browse ref points: { tok: "m" | "s" | "a" (both) | "c<category>", code }, or null. Refs: browse:g:<tok>:<code>; the
 *  first refs, with names (browse:genre:<name>, browse:genre:m|s:<name>, browse:genre:c:<Category>:<name>) still answer. */
function browseTarget(parts) {
  const decode = (raw) => { try { return decodeURIComponent(raw); } catch { return raw; } };
  if (parts[1] === "g") {
    const code = Number(parts[3]);
    return /^(m|s|a|c[1-5])$/.test(String(parts[2])) && parts.length === 4 && isCode(code) ? { tok: parts[2], code } : null;
  }
  if (parts[1] !== "genre") return null;
  let tok = "a", from = 2;
  if (parts[2] === "c") {
    const cat = codeOfName(parts[3]);
    if (parts.length < 5 || !isCat(cat)) return null;
    tok = "c" + cat; from = 4;
  } else if ((parts[2] === "m" || parts[2] === "s") && parts.length >= 4) { tok = parts[2]; from = 3; }
  const code = codeOfName(decode(parts.slice(from).join(":")));
  return code ? { tok, code } : null;
}

export async function browse(ref, cursor) {
  const parts = String(ref).split(":");
  const B = stored("buckets", {});
  let list, kind = "";
  const target = browseTarget(parts);
  if (parts[1] === "h") {
    // browse:h:<m|s|a>:<row>: a curated row, whole (the titles that are imported)
    const row = curatedRows().find((x) => String(x.r) === String(parts[3]));
    if (parts.length !== 4 || !/^[msa]$/.test(String(parts[2])) || !HOME_ROW_NAMES[parts[3]]) throw kino.error("not_found", "unknown browse ref: " + ref, { userMessage: t("notFound") });
    list = row ? row.ids.map(String) : [];
    if (parts[2] !== "a") kind = parts[2];
  } else if (parts[1] === "recent") list = unique([...recentBucket(B, "m")[0], ...stored("recentM", [])]);
  else if (parts[1] === "recentTv") list = unique([...recentBucket(B, "s")[0], ...stored("recentS", [])]);
  else if (target && target.tok[0] === "c") {
    // a genre inside a category tab: the newest of its bucket, ok first
    const [o, r] = bucketOf(B, `${target.tok.slice(1)}/${target.code}`);
    list = [...o, ...r];
  } else if (target) {
    // both kinds (Kino's home) or one (a tab's row): the ok ones of its buckets, then the genre's list
    if (target.tok === "m" || target.tok === "s") kind = target.tok;
    const g = stored("genres", {});
    const all = Array.isArray(g[target.code]) ? g[target.code] : [];
    const ok = kind ? bucketOf(B, kindKey(kind, target.code))[0] : merge(bucketOf(B, kindKey("m", target.code)), bucketOf(B, kindKey("s", target.code)))[0];
    list = unique([...ok, ...all]);
  } else throw kino.error("not_found", "unknown browse ref: " + ref, { userMessage: t("notFound") });
  const hidden = hiddenSet();
  if (hidden.size) list = list.filter((i) => !hidden.has(String(i)));
  const from = Math.max(0, parseInt(cursor || "0", 10) || 0);
  if (kind) return kindPage(list, from, kind);
  const items = await cards(list.slice(from, from + PAGE));
  return { items, next: from + PAGE < list.length ? String(from + PAGE) : undefined };
}

export async function search(query) {
  const q = (typeof query === "string" ? query : (query && query.q) || "").trim();
  if (!q) return [];
  const ids = [];
  for (let page = 0; page < SEARCH_PAGES; page++) {
    const r = await kino.catalog.search({ q, limit: SEARCH_PAGE, offset: page * SEARCH_PAGE });
    for (const it of r.items) if (/^t:[^:]+$/.test(it.id)) ids.push(it.id.slice(2));
    if ((page + 1) * SEARCH_PAGE >= r.total || !r.items.length) break;
  }
  return cards(ids);
}

// ---- details / episodes ----

const parseRef = (ref) => {
  const m = /^([ms]):([^:]+)$/.exec(String(ref || ""));
  return m ? { kind: m[1], id: m[2] } : null;
};

async function titleOf(id, kind) {
  const [m] = await titles([id]);
  if (!m || (kind && m.k !== kind)) return null;
  return m;
}

const info = (m) => ({
  title: m.t,
  poster: m.p,
  backdrop: m.b,
  genres: genresOf(m),
  year: yearOf(m.y),
  ids: idsOf(m),
});

export async function details(ref) {
  const r = parseRef(ref);
  if (!r) return null;
  const m = await titleOf(r.id, r.kind === "s" ? "s" : "m");
  if (!m) throw kino.error("not_found", "not in catalog: " + ref, { userMessage: t("notFound") });
  return { ...info(m), ...(m.o && m.o !== m.t ? { originalTitle: m.o } : {}) };
}

/** A series' "S.E" keys in order (inline in its record, or in its key pages). */
async function keysOf(m) {
  let joined = typeof m.e === "string" ? m.e : "";
  if (!joined && m.n > 0) {
    const pages = await getAll(Array.from({ length: m.n }, (_, j) => `t:${m.i}:k${j}`));
    const byId = new Map(pages.map((p) => [p.id, p]));
    joined = Array.from({ length: m.n }, (_, j) => (byId.get(`t:${m.i}:k${j}`)?.data?.e) || "").filter(Boolean).join(",");
  }
  return joined.split(",").filter(Boolean);
}

export async function episodes(ref) {
  const r = parseRef(ref);
  if (!r || r.kind !== "s") throw kino.error("not_found", "not a series ref", { userMessage: t("notFound") });
  const m = await titleOf(r.id, "s");
  if (!m) throw kino.error("not_found", "series not in catalog: " + r.id, { userMessage: t("notFound") });
  const out = [];
  for (const key of await keysOf(m)) {
    const [s, e] = key.split(".").map(Number);
    if (!Number.isFinite(s) || !Number.isFinite(e)) continue;
    out.push({ season: s, number: e, ref: `e:${m.i}:${s}:${e}`, title: `${t("episode")} ${e}` });
  }
  out.sort((x, y) => x.season - y.season || x.number - y.number);
  return { series: info(m), episodes: out };
}

// ---- resolve ----

const HOST_LABEL = /^[a-z0-9-]+$/i;
const SECOND_LEVEL = /^(co|com|net|org|gov|gob|edu|ac|ne|or|go|nom|ltd|plc)$/; // under a country code: voe.co.uk, x.com.br
/** "voe.sx" -> "Voe", "dl.streamtape.com" -> "Streamtape", "www.streamz.co.uk" -> "Streamz": the site's name, capitalized. */
function hostName(host) {
  const labels = String(host || "").toLowerCase().replace(/^www\./, "").split(".").filter((x) => HOST_LABEL.test(x));
  let at = labels.length - 2;
  if (labels.length >= 3 && labels[labels.length - 1].length === 2 && SECOND_LEVEL.test(labels[labels.length - 2])) at--;
  const name = at >= 0 ? labels[at] : labels[0] || "";
  return name.charAt(0).toUpperCase() + name.slice(1);
}
const QUALITY = [[16, "2160p"], [8, "1080p"], [4, "720p"], [2, "480p"], [1, "360p"]];
/** The best quality of a mask (1 = 360 ... 16 = 2160), "" when unknown. */
const qualityOf = (mask) => { const q = QUALITY.find(([bit]) => (Number(mask) || 0) & bit); return q ? q[1] : ""; };
/** "Latino · Voe · 1080p": the language ("?" unknown), the site, the quality when known. */
const label = (sv) => {
  const L = (isEs() ? T.es : T.en).lang;
  return [L[sv[1]] || L["?"], hostName(sv[5]), qualityOf(sv[2])].filter(Boolean).join(" · ");
};

/** A short stable hash of a URL (FNV-1a, 32 bits, hex): names a copy inside its title or episode. */
function hash(url) {
  let h = 0x811c9dc5;
  for (let i = 0; i < url.length; i++) { h ^= url.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(16).padStart(8, "0");
}

/** The preferred language first, then the faster (kbps), then the better quality; the catalog's order breaks ties. */
function ranked(list) {
  const pref = String(cfg("audio", "L"));
  const speed = (sv) => (typeof sv[3] === "number" ? sv[3] : -1);
  return list
    .map((sv, at) => ({ sv, at }))
    .sort((a, b) => Number(b.sv[1] === pref) - Number(a.sv[1] === pref) || speed(b.sv) - speed(a.sv) || (b.sv[2] || 0) - (a.sv[2] || 0) || a.at - b.at)
    .map((x) => x.sv);
}

/** Every server of a movie (key "s") or of an episode (key "S.E"), from the title's stored blocks; null: no such title. */
async function serversOf(id, kind, key) {
  const m = await titleOf(id, kind);
  if (!m) return null;
  const prefix = kind === "s" ? "e" : "v";
  const count = Number(kind === "s" ? m.eb : m.vb) || 0;
  const blocks = await getAll(Array.from({ length: count }, (_, n) => `${prefix}:${id}:${n}`));
  const byId = new Map(blocks.map((b) => [b.id, b]));
  const out = [];
  for (let n = 0; n < count; n++) {
    const data = byId.get(`${prefix}:${id}:${n}`)?.data || {};
    const list = data[key];
    if (Array.isArray(list)) out.push(...list);
  }
  return out;
}

const missing = (e) => !!(e && (e.resolverMissing || /not installed|provider_missing/.test(String(e.message || ""))));

function resolverMissingError() {
  const e = kino.error("unavailable", "kino-resolver not installed", { userMessage: t("needResolver") });
  try { /** @type {any} */ (e).resolverMissing = true; } catch { /* sealed */ }
  return e;
}

/**
 * One copy through the shared resolver, the catalog's URL and referer exactly as stored: { stream }, or { state } when it did
 * not play: "dead" (the resolver answered with no stream), "timeout" or "failed" (the call failed). Only a missing resolver
 * throws.
 */
async function tryCopy(sv) {
  let res;
  try { res = await kino.plugins.call("resolver", "resolve", { url: sv[0], referer: sv[4] || null }); }
  catch (e) {
    if (e && e.code === "provider_missing") throw resolverMissingError();
    // the call did not get an answer (the resolver itself never throws for a link): timeout, or failed (offline, busy, limited)
    return { state: e && e.code === "timeout" ? "timeout" : "failed" };
  }
  const s = (res && Array.isArray(res.streams) ? res.streams : []).find((x) => x && x.url);
  // dead only when the resolver says so (res.error "dead"); any other empty answer (needs_browser, an unknown failure) is just failed
  if (!s) return { state: res && res.error === "dead" ? "dead" : "failed" };
  const headers = {};
  if (s.referer) headers.Referer = s.referer;
  if (Array.isArray(s.headers)) { for (const h of s.headers) if (h && h.name) headers[h.name] = String(h.value); }
  else if (s.headers && typeof s.headers === "object") Object.assign(headers, s.headers);
  return { stream: { url: s.url, mime: s.kind === "hls" ? "application/x-mpegURL" : "video/mp4", headers, expiresInSeconds: 3600 } };
}

/** One copy's stream; throws when it does not play. */
async function play(sv) {
  const r = await tryCopy(sv);
  if (r.stream) return r.stream;
  throw kino.error("unavailable", "copy " + r.state);
}

/** ref -> { kind, id, key, copy } where copy is the alternative's hash ("" for a title or an episode). */
function parsePlay(ref) {
  let m = /^m:([^:]+)$/.exec(ref);
  if (m) return { kind: "m", id: m[1], key: "s", copy: "" };
  m = /^e:([^:]+):(\d+):(\d+)$/.exec(ref);
  if (m) return { kind: "s", id: m[1], key: `${m[2]}.${m[3]}`, copy: "" };
  m = /^c:m:([^:]+):([0-9a-f]{8})$/.exec(ref);
  if (m) return { kind: "m", id: m[1], key: "s", copy: m[2] };
  m = /^c:e:([^:]+):(\d+):(\d+):([0-9a-f]{8})$/.exec(ref);
  if (m) return { kind: "s", id: m[1], key: `${m[2]}.${m[3]}`, copy: m[4] };
  return null;
}

const copyRef = (p, sv) => (p.kind === "m" ? `c:m:${p.id}:${hash(sv[0])}` : `c:e:${p.id}:${p.key.replace(".", ":")}:${hash(sv[0])}`);

/**
 * No copy loaded (or none is listed): the catalog may be stale (servers change), so the index is read again for the next
 * try, only while resolve has time for it (it has 20 s); later the read is marked due and the next step or catch-up does
 * it. The changes it names are applied by the screen's catch-up and by setup (there is no background job).
 */
async function noCopy(s, t0, tried, online) {
  let read = false;
  if (Date.now() - t0 < REFRESH_BEFORE_MS) {
    try { read = await ensureFresh({ force: true, timeoutMs: REFRESH_INDEX_MS, home: false }); } catch { /* offline: marked due below */ }
  }
  if (typeof online === "function") online(read);
  if (!read) { try { markRefreshDue(); } catch { /* storage refused: the 6 h refresh still comes */ } }
  // `tried`: the copies that were tried and how they ended, for Kino to report (an app that does not read it ignores it:
  // kino.error takes only `userMessage` from its options)
  return kino.error("not_found", "no copy loaded for " + s, { userMessage: t("noStreams"), ...(tried && tried.length ? { tried } : {}) });
}

export async function resolve(ref) {
  const t0 = Date.now();
  const s = String(ref || "");
  const p = parsePlay(s);
  if (!p) throw kino.error("not_found", "bad ref: " + s, { userMessage: t("notFound") });
  const all = await serversOf(p.id, p.kind, p.key);
  if (!all) throw kino.error("not_found", "not in catalog: " + s, { userMessage: t("notFound") });
  if (!all.length) throw await noCopy(s, t0);
  if (p.copy) {
    const sv = all.find((x) => hash(x[0]) === p.copy);
    if (!sv) throw kino.error("not_found", "copy gone: " + s, { userMessage: t("notFound") });
    try { const stream = await play(sv); if (p.kind === "m") forgetFailed(p.id); noteSeen(p); return stream; } catch (e) {
      if (missing(e)) throw e;
      throw kino.error("unavailable", "copy failed", { userMessage: t("noStreams") });
    }
  }
  const list = ranked(all);
  const started = Date.now();
  const failed = new Set();
  const tried = [];
  const most = Math.min(list.length, MAX_TRIES);
  for (let i = 0; i < most && Date.now() - started < TRY_BUDGET_MS; i++) {
    const r = await tryCopy(list[i]);
    if (!r.stream) { failed.add(list[i]); tried.push({ url: list[i][0], referer: list[i][4] || null, state: r.state }); continue; }
    if (p.kind === "m") forgetFailed(p.id);
    noteSeen(p);
    // the copies that failed here go last, so Kino does not try known-dead ones first
    const rest = list.filter((_, j) => j !== i);
    const order = [...rest.filter((sv) => !failed.has(sv)), ...rest.filter((sv) => failed.has(sv))];
    return { ...r.stream, alternatives: order.map((sv) => ({ label: label(sv), ref: copyRef(p, sv) })) };
  }
  // every copy of the title was tried and each one answered dead (never a timeout, the network, a limit), and this resolve
  // proved the phone is online (the index read worked): only then it hides the movie for a week. Offline, the resolver too
  // answers "dead" for a host it cannot reach.
  const allDead = tried.length === list.length && tried.every((x) => x.state === "dead") && p.kind === "m";
  throw await noCopy(s, t0, tried.slice(0, TRIED_MAX), (online) => { if (allDead && online) noteFailed(p.id); });
}

// ---- screen: the resolver gate (std), the catalog gate and the tabs ----

const CATCHUP_MS = 2500; // the screen's timer while the catalog catches up with the changes
const EVENT_MS = 17000; // an event's work ends by this long after it starts (Kino cuts it at 20 s)
const CHAIN_MS = 1500; // a gate step this quick (a download) is followed by another in the same event
const RETRY_MAX = 30; // ticks a failing import waits at most before it tries again (backoff: 1, 2, 4... ticks)
const CATCHUP_BUDGET_MS = 3000; // a catch-up step's own budget: the person's taps wait behind it on the screen's worker

/** The tabs: Películas, Series, then one per category (a tab with no titles is not shown). */
const TABS = [
  { id: "movies", kind: "m", label: T.es.tabMovies, labelEn: T.en.tabMovies },
  { id: "series", kind: "s", label: T.es.tabSeries, labelEn: T.en.tabSeries },
  ...[["anime", 1], ["doramas", 2], ["documentales", 3], ["animados", 4]]
    .map(([id, cat]) => ({ id, cat, label: nameOf(cat, true), labelEn: nameOf(cat, false) })),
];
const tabIds = new Set(TABS.map((x) => x.id));

/** The tabs that have titles (`cats`, kept by sync); every kind's tab when the install has none (an older one). */
function visibleTabs() {
  const c = stored("cats", null);
  // Donghua is a row inside Anime: a catalog with only Donghua still has the Anime tab
  const shown = c && typeof c === "object" ? TABS.filter((x) => Number(c[x.cat || x.kind]) > 0 || (x.cat === 1 && Number(c[5]) > 0)) : TABS.filter((x) => x.kind);
  return shown.length ? shown : [TABS[0]];
}

/** A kind tab's (movies, series) row specs. */
function kindSpecs(B, kind, hidden) {
  const tv = kind === "s";
  const specs = [{ id: tv ? "recentTv" : "recent", title: tv ? T.es.recentTv : T.es.recent, titleEn: tv ? T.en.recentTv : T.en.recent, ref: tv ? "browse:recentTv" : "browse:recent", ids: rowIds(recentBucket(B, kind), hidden) }];
  for (const code of genreNames(B, kind + "/", MIN_KIND_GENRE).slice(0, HOME_GENRES)) specs.push(genreSpec(code, `browse:g:${kind}:${code}`, rowIds(bucketOf(B, `${kind}/${code}`), hidden)));
  return specs;
}

/** A category tab's row specs: its Películas and Series, Donghua inside Anime, then its genres. */
function catSpecs(B, cat, hidden) {
  const specs = [
    { id: "cat:m", title: T.es.catMovies, titleEn: T.en.catMovies, ref: `browse:g:m:${cat}`, ids: rowIds(bucketOf(B, cat + ":m"), hidden) },
    { id: "cat:s", title: T.es.catSeries, titleEn: T.en.catSeries, ref: `browse:g:s:${cat}`, ids: rowIds(bucketOf(B, cat + ":s"), hidden) },
  ];
  if (cat === 1) specs.push({ id: "donghua", title: nameOf(5, true), titleEn: nameOf(5, false), ref: "browse:g:a:5", ids: rowIds(merge(bucketOf(B, "5:m"), bucketOf(B, "5:s")), hidden) });
  for (const code of genreNames(B, cat + "/").slice(0, HOME_GENRES)) specs.push(genreSpec(code, `browse:g:c${cat}:${code}`, rowIds(bucketOf(B, `${cat}/${code}`), hidden)));
  return specs;
}

/** One tab from the local catalog: a hidden row that feeds std's slides, then the rows. Runs from screenEvent only. */
async function loadTab(tab) {
  const def = TABS.find((x) => x.id === tab) || TABS[0];
  const B = stored("buckets", {});
  const hidden = hiddenSet();
  const specs = def.cat ? [seenSpec(hidden, "", def.cat === 1 ? [1, 5] : [def.cat]), ...catSpecs(B, def.cat, hidden)] : [seenSpec(hidden, def.kind, null), ...curatedSpecs(hidden, def.kind), ...kindSpecs(B, def.kind, hidden)];
  const catMix = (c) => merge(bucketOf(B, c + ":m"), bucketOf(B, c + ":s"));
  const mainBucket = def.cat === 1 ? merge(catMix(1), catMix(5)) : def.cat ? catMix(def.cat) : recentBucket(B, def.kind);
  const { rows, slides } = await dress(specs, slideIds(mainBucket, hidden));
  return { rows: slides.length ? [{ id: "slides", hidden: true, items: slides }, ...rows] : rows };
}

let std = null;
let stdTabs = "";
/** std's screen over the tabs there are now (it is made again when a category appears or goes). */
function standard() {
  const tabs = visibleTabs();
  const sig = tabs.map((x) => x.id).join();
  if (std && sig === stdTabs) return std;
  stdTabs = sig;
  return (std = makeStandardScreen({
    kino, name: "MegaVideo", logo: LOGO, logoAspect: LOGO_ASPECT, needsResolver: true, hasSettings: true,
    tabs: tabs.map(({ id, label, labelEn }) => ({ id, label, labelEn })),
    loadTab: async (tab) => loadTab(tab),
    extras: { actions: () => [{ type: "IconButton", key: "exploreButton", icon: "filter_list", labelText: "Explorar", labelTextEn: "Explore", tooltip: "Explorar con filtros", tooltipEn: "Explore with filters", onPressed: "explore" }],
      top: (ctx) => (ctx && ctx.state && ctx.state.importing
      ? [{ type: "Text", key: "importing", color: "muted", text: T.es.importing(int(ctx.state.importPct)), textEn: T.en.importing(int(ctx.state.importPct)) }] : []) },
  }));
}

/** The catalog gate's bar, merged into Kino's own (one bar: Close + "MegaVideo"). */
function gateBar() {
  return { type: "AppBar", title: "MegaVideo", mergeWithKinoBar: true, dense: true,
    leading: { type: "IconButton", icon: "close", onPressed: "close_screen", labelText: "Cerrar", labelTextEn: "Close" } };
}

const int = (v) => { const n = Number(v); return Number.isFinite(n) ? Math.trunc(n) : 0; };
/**
 * The gate's timer event: Retry gives it a new name, as Kino switches a timer off (by name) after 3 failed ticks. A name
 * is ^[A-Za-z0-9._~-]{1,128}$ (Kino drops any other, and the timer with it): "syncTick", then "syncTick.<n>".
 */
const tickEvent = (state) => (int(state.syncGen) > 0 ? `syncTick.${int(state.syncGen)}` : "syncTick");
const isTick = (name) => /^syncTick([.-]\d+)?$/.test(String(name));

/**
 * The catalog gate: "Preparando el catálogo… N %" with sync's step ticking on a timer, or Retry when a step failed. A
 * Retry is always there while it prepares too: a timer Kino switched off (3 ticks that timed out) shows no failure.
 */
function gateView(state, device, phase) {
  const children = [
    { type: "Text", text: "MegaVideo", style: "h1" },
    { type: "Text", text: T.es.gateIntro, textEn: T.en.gateIntro, style: "p" },
  ];
  if (phase === "syncing") {
    const p = Math.min(1, Math.max(0, Number(state.progress) || 0));
    const pct = Math.floor(p * 100);
    // until the first import progress the bar is indeterminate (a download has no percentage), with the step's own line
    children.push(p > 0
      ? { type: "LinearProgressIndicator", value: p, labelText: T.es.preparing(pct), labelTextEn: T.en.preparing(pct) }
      : { type: "LinearProgressIndicator", labelText: T.es.preparingStart, labelTextEn: T.en.preparingStart });
    if (state.label) children.push({ type: "Text", text: String(state.label), style: "p" });
    children.push({ type: "TextButton", labelText: T.es.retryLabel, labelTextEn: T.en.retryLabel, onPressed: "download" });
  } else {
    if (state.noSpace) children.push({ type: "Text", text: T.es.noSpace, textEn: T.en.noSpace, style: "p" });
    children.push({ type: "ElevatedButton", labelText: T.es.retryLabel, labelTextEn: T.en.retryLabel, onPressed: "download" });
    children.push(supportNode(device));
  }
  const tree = { type: "Scaffold", appBar: gateBar(), body: { type: "Column", mainAxisAlignment: "center", crossAxisAlignment: "center", padding: 24, children } };
  return phase === "syncing" ? { ...tree, every: [{ ms: 1000, event: tickEvent(state) }] } : tree;
}

/**
 * The screen once the gates are past: std's own page for the resolver gate and Settings; every catalog screen sits in the Cine
 * shell (src/ui/shell.js). Until the sections have their own views (P2-P4) a section's body is std's tab body, so the data and
 * its loading (the tab events, the poll timer) work as before.
 */
async function catalogView(c, settings) {
  if (settings || !(c.installed && c.installed[RESOLVER_REPO])) return standard().screen(c);
  const section = typeof (c.state || {}).section === "string" ? c.state.section : "home";
  // Back from any section but the first goes to the first (Kino closes the screen by itself when this call fails)
  const root = section === "home" ? {} : { onBack: "nav.home" };
  if (section === "menu") return shell(c, { section, body: menuBody(), root });
  const t = await standard().screen(c);
  if (t && t.every) root.every = t.every;
  return shell(c, { section, body: t.body, root });
}

/** The std tab a section shows meanwhile: kinds and categories have their own tab, the rest the first. */
function tabOfSection(section) {
  const tabs = visibleTabs();
  const want = section === "kind.m" ? "movies" : section === "kind.s" ? "series" : /^cat\.\d+$/.test(section) ? (TABS.find((x) => x.cat === (Number(section.slice(4)) === 5 ? 1 : Number(section.slice(4)))) || {}).id : null;
  return (tabs.find((x) => x.id === want) || tabs[0]).id;
}

/** A "nav.<section>" event: Explorar is its own route, the menu is a section, the others pick a section (and its std tab). */
async function navigate(ev, section) {
  if (section === "explore") return { route: { push: "explore" }, state: { ex: exState(ev && ev.state) } };
  if (section === "menu") return { state: { section } };
  if (section === "seen") return { state: { section } };
  const tab = tabOfSection(section);
  const o = await standard().screenEvent({ ...ev, name: "tab", value: tab });
  return { state: { ...((o && o.state) || {}), section } };
}

/** PURE VIEW: only from `state` (Kino forbids network or data access here); screenEvent loads everything. */
export async function screen(arg) {
  const c = arg && typeof arg === "object" ? arg : {};
  const device = c.device || "phone";
  const state = c.state || {};
  const settings = c.route && c.route.name === "settings";
  // Once the resolver is there, the catalog has to be prepared before anything can be listed.
  if (c.installed && c.installed[RESOLVER_REPO] && !settings) {
    if (state.syncing) return gateView(state, device, "syncing");
    if (state.syncFailed) return gateView(state, device, "failed");
  }
  if (c.route && c.route.name === "explore" && (!c.installed || c.installed[RESOLVER_REPO]) && !state.syncing && !state.syncFailed) return exView(c);
  const tree = await catalogView(c, settings);
  // A usable catalog with changes still to apply: the rows are on show and a timer applies them, one step at a time.
  if (state.catchUp && c.installed && c.installed[RESOLVER_REPO] && !settings && tree && typeof tree === "object") {
    const own = { ms: state.importing ? 1000 : CATCHUP_MS, event: "catchUp" }; // Kino's floor is 1 s
    const std = tree.every ? (Array.isArray(tree.every) ? tree.every : [tree.every]) : [];
    return { ...tree, every: [...std, own] };
  }
  return tree;
}

const pctNow = () => Math.min(99, Math.floor(progressNow() * 100));
/** The state's import flags: the label on the tabs while the base is still coming in. */
const importFlags = () => { const s = status(); return s.importing ? { importing: true, importPct: pctNow() } : { importing: false, importPct: 100 }; };
/** A step, and another at once when it was quick (a download only): the timer between steps is not waited for. */
async function stepChain(opts = {}) {
  const t = Date.now();
  const deadline = t + EVENT_MS;
  const r = await step({ ...opts, deadline });
  // only when what is left of the event covers a whole download; the second step's failure leaves the first's answer
  if (!r.done && Date.now() - t < CHAIN_MS && status().importing && deadline - Date.now() >= FILE_TIMEOUT_MS) {
    try { return await step({ ...opts, deadline }); } catch (e) { try { kino.log("chained step failed: " + ((e && (e.code || e.message)) || e)); } catch { /* no log */ } }
  }
  return r;
}
// ---- Explorar ----

const EX_CANDIDATES = 3000; // titles read at most to answer one set of filters
const EX_UNFILTERED = 1500; // newest of each kind when nothing narrows the list
let exMemo = null; // { key, recs, total }: the results of the filters on show, unsorted and slim (the order is applied per view)

const exGenres = () => { const g = stored("gnames", []); return Array.isArray(g) ? g.filter((x) => isCode(x) && !isCat(x)) : []; };
const exState = (state) => exOf(state && state.ex, exGenres());

/** The ids that may pass `ex`: the lists the filters name, intersected (each list is cut to its newest, so this is the newest that pass). */
function exCandidates(ex) {
  const kinds = ex.k === "all" ? ["m", "s"] : [ex.k];
  const lists = [];
  const F = stored("facets", {});
  const fromFacets = (make, onlyOk) => kinds.flatMap((k) => { const b = F[make(k)]; return Array.isArray(b) && b.length === 2 ? (onlyOk ? b[0] : [...b[0], ...b[1]]) : []; });
  if (ex.y) lists.push(fromFacets((k) => `y:${k}:${ex.y}`));
  if (ex.l) lists.push(fromFacets((k) => `l:${k}:${ex.l}`));
  if (ex.c || ex.g) { const G = stored("genres", {}); for (const code of [ex.c, ex.g]) if (code) lists.push(Array.isArray(G[code]) ? G[code] : []); }
  if (!lists.length && ex.v) lists.push(fromFacets((k) => `k:${k}`, true));
  if (!lists.length) lists.push(kinds.flatMap((k) => stored(k === "s" ? "recentS" : "recentM", []).slice(0, EX_UNFILTERED)));
  lists.sort((a, b) => a.length - b.length);
  const sets = lists.slice(1).map((l) => new Set(l));
  return unique(lists[0]).filter((id) => sets.every((s) => s.has(id))).slice(0, EX_CANDIDATES);
}

/** What the results depend on: the filters (not the order) and the catalog's state (a change of titles, a hidden one). */
const exKey = (ex) => JSON.stringify([ex.k, ex.c, ex.g, ex.y, ex.l, ex.v, kino.storage.get("seq"), kino.storage.get("titles"), hiddenSet().size]);
const slim = (m) => { const o = { i: m.i, k: m.k, t: m.t }; for (const f of ["y", "p", "b", "ok", "g", "l", "tm", "im"]) if (m[f] !== undefined) o[f] = m[f]; return o; };

/** The results of `ex`: read once and kept while the screen is on the same filters and the same catalog. The count is what
 *  the list holds (the newest titles that pass), never more than a person can page to. */
async function exRun(ex) {
  const key = exKey(ex);
  if (exMemo && exMemo.key === key) return exMemo;
  const hidden = hiddenSet();
  const ids = exCandidates(ex).filter((i) => !hidden.has(i));
  const recs = (await titles(ids)).filter((m) => matches(m, ex)).map(slim);
  return (exMemo = { key, recs, total: recs.length });
}

/** The screen's state for the filters `ex` once their results are in. */
async function exPatch(ex) {
  await exRun(ex);
  return { state: { ex, exSig: exKey(ex) } };
}

async function exView(c) {
  const state = c.state || {};
  const ex = exState(state);
  const have = exMemo && exMemo.key === exKey(ex);
  return exploreTree({ ex, genres: exGenres(), items: have ? sorted(exMemo.recs, ex.o).slice(0, ex.n).map(card) : null, total: have ? exMemo.total : 0 });
}

/** The filter events: each sets one filter and starts the list over. */
const EX_EVENTS = {
  exKind: (ex, v) => ({ ...ex, k: v }), exCat: (ex, v) => ({ ...ex, c: v === "all" ? 0 : Number(v) }), exGenre: (ex, v) => ({ ...ex, g: v === "all" ? 0 : Number(v) }),
  exYear: (ex, v) => ({ ...ex, y: v === "all" ? "" : v }), exLang: (ex, v) => ({ ...ex, l: v === "all" ? "" : v }), exOk: (ex, v) => ({ ...ex, v: v ? 1 : 0 }),
  exOrder: (ex, v) => ({ ...ex, o: v }), exClear: (ex) => ({ ...EX_DEFAULT, o: ex.o }),
};

const progressNow = () => { const s = status(); return s.total ? Math.min(1, s.cursor / s.total) : 0; };

/** The catalog is ready: std's own `open` (the tab to load) merged with this plugin's flags. */
async function ready(ev, extra = {}) {
  const o = await standard().screenEvent({ ...ev, name: "open" });
  return { state: { ...extra, ready: true, ...((o && o.state) || {}) } };
}

export async function screenEvent(ev) {
  const raw = ev && (ev.name != null ? ev.name : ev.event);
  const name = isTick(raw) ? "syncTick" : raw;
  try {
    switch (name) {
      case "open": {
        // No catalog (or an import in flight): the gate prepares it, with no tap needed.
        if (!status().usable) return { state: { ready: true, syncing: true, syncFailed: false, progress: progressNow() } };
        // A catalog the person can already use (even with the base still coming in): its rows at once, all local; the catchUp
        // timer reads the index, takes in changes and finishes the import.
        return ready(ev, { syncing: false, catchUp: true, ...importFlags() });
      }
      case "catchUp": {
        // Only a catalog that went away (a new base cleared it) sends the person back to the gate.
        const gate = (label) => ({ state: { syncing: true, syncFailed: false, catchUp: false, progress: progressNow(), ...(label ? { label } : {}) } });
        if (!status().usable) return gate();
        const st = (ev && ev.state) || {};
        // a failing import waits (1, 2, 4... ticks) before it tries again, and never gives up while the base is still coming in
        if (int(st.wait) > 0) return { state: { catchUp: true, wait: int(st.wait) - 1, ...importFlags() } };
        const deadline = Date.now() + EVENT_MS;
        try {
          let tried = false; // one index read per tick at most: ensureFresh reads it when stale or owed, then step does not
          try { await ensureFresh({ deadline }); tried = true; } catch (e) { try { kino.log("refresh failed: " + ((e && (e.code || e.message)) || e)); } catch { /* no log */ } }
          const seq = kino.storage.get("seq");
          // once the rows are on show a step is short (3 s) and alone: the person's taps wait behind it
          const r = await step({ budgetMs: CATCHUP_BUDGET_MS, indexTried: tried, deadline });
          if (!status().usable) return gate(r.label); // the step started a new base: the gate's ticks finish it
          if (!r.done) return { state: { catchUp: true, retry: 0, wait: 0, ...importFlags() } };
          if (kino.storage.get("seq") === seq) return { state: { catchUp: false, retry: 0, wait: 0, ...importFlags() } };
          // changes were applied: the loaded rows are read again, so the new titles show without reopening
          const o = await standard().screenEvent({ ...ev, name: "retry" });
          return { state: { catchUp: false, retry: 0, wait: 0, ...importFlags(), ...((o && o.state) || {}) } };
        } catch (e) {
          try { kino.log("catchUp failed: " + ((e && (e.code || e.message)) || e)); } catch { /* no log */ }
          if (status().importing) {
            const retry = int(st.retry) + 1;
            return { state: { catchUp: true, retry, wait: Math.min(RETRY_MAX, 2 ** (retry - 1)), ...importFlags() } };
          }
          return { state: { catchUp: false, ...importFlags() } };
        }
      }
      case "download": // Retry: a new timer name, so a timer Kino switched off ticks again
        return { state: { syncing: true, syncFailed: false, noSpace: false, syncGen: int(ev && ev.state && ev.state.syncGen) + 1 } };
      case "syncTick": {
        let r;
        try { r = await stepChain(); } catch (e) {
          try { kino.log("syncTick failed: " + ((e && (e.code || e.message)) || e)); } catch { /* no log */ }
          // the rows can already be drawn (part 1 is in): the catch-up goes on, with its own retries
          if (status().usable && !(e && e.code === "no_space")) return ready(ev, { syncing: false, syncFailed: false, progress: progressNow(), catchUp: true, ...importFlags() });
          const noSpace = !!(e && e.code === "no_space");
          const toast = noSpace ? { text: T.es.noSpace, textEn: T.en.noSpace, role: "error" } : { text: T.es.prepareFailed, textEn: T.en.prepareFailed, role: "error" };
          return { state: { syncing: false, syncFailed: true, noSpace }, toast };
        }
        // The gate ends once the base is in (the catalog is usable); the changes still pending go on behind the rows.
        if (!r.done && !status().usable) return { state: { syncing: true, progress: r.progress, label: r.label } };
        return ready(ev, { syncing: false, syncFailed: false, progress: status().ready ? 1 : progressNow(), catchUp: !r.done, ...importFlags() });
      }
      case "explore":
        // the page opens at once (a loading state); its timer reads the results
        return { route: { push: "explore" }, state: { ex: exState(ev && ev.state) } };
      case "exLoad":
        return exPatch(exState(ev && ev.state));
      case "exMore": {
        const ex = exState(ev && ev.state);
        return { state: { ex: { ...ex, n: ex.n + 60 } } };
      }
      case "close_screen":
        return { close: true };
      default:
        if (navSection(name)) return navigate(ev, navSection(name));
        if (typeof name === "string" && Object.hasOwn(EX_EVENTS, name)) {
          const v = ev && ev.value !== undefined ? ev.value : ev && ev.arg;
          const ex = exOf(EX_EVENTS[name](exState(ev && ev.state), typeof v === "boolean" ? v : String(v == null ? "all" : v)), exGenres());
          return exPatch({ ...ex, n: 60 });
        }
        return (await standard().screenEvent(ev)) || {};
    }
  } catch (e) {
    try { kino.log("screenEvent " + name + " failed: " + ((e && (e.code || e.message)) || e)); } catch { /* no log */ }
    // A failed `open` shows the tab as failed, so its Retry banner is there (no timer would ever load it otherwise).
    if (name === "open" || name === "syncTick") {
      const tab = ev && ev.state && tabIds.has(ev.state.tab) ? ev.state.tab : visibleTabs()[0].id;
      return { state: { ready: true, syncing: false, tab, pending: [], failed: { [tab]: true } } };
    }
    return { state: { ready: true, syncing: false } };
  }
}

// ---- setup (apiVersion 30): Kino drives the same step the gate does ----

/** Cheap, unattended (also at app start): ready = a catalog finished and no import in flight. */
export async function setupStatus() {
  await null;
  const s = status();
  // Kino holds every call to the plugin until this says ready: the catalog is usable once part 1 is in (the rest comes in
  // behind the screen's rows)
  if (s.usable) return { ready: true };
  const T2 = isEs() ? T.es : T.en;
  const out = { ready: false, label: s.noSpace ? T2.noSpace : s.importing ? T2.preparing(Math.floor(progressNow() * 100)) : T2.setupMissing };
  if (s.importing && s.total) out.progress = progressNow();
  return out;
}

/** One bounded step (under 20 s) of the same work: download, open, import, then the changes. */
export async function setupRun() {
  let r;
  try { r = await step(); } catch (e) {
    const msg = e && e.code === "no_space" ? t("noSpace") : t("setupFailed");
    throw kino.error("unavailable", "catalog step failed: " + ((e && (e.code || e.message)) || e), { userMessage: msg });
  }
  // Done once part 1 is in (setupStatus is ready then); the rest of the base and the changes are taken in behind the screen's rows.
  return r.done || status().usable ? { done: true, progress: 1 } : { done: false, progress: r.progress, label: r.label };
}

// ---- settings status ----

export async function settingsStatus(key) {
  await null;
  if (key !== "indexStatus") return { text: "?", textEn: "?" };
  const m = stored("recentM", []).length;
  const s = stored("recentS", []).length;
  return { text: T.es.status(m, s), textEn: T.en.status(m, s) };
}
