// @ts-check
/// <reference path="../kino.d.ts" />
// MegaVideo: a Kino plugin whose catalog is published as index-v3.json (the lists, the base parts and the chunks of changes) and one
// file per title (its links; the format is in README.md). The index is kept in kino.catalog by src/catalog/sync.js, a title's links
// by src/catalog/titlefile.js when the title is opened.
//
// Refs:  m:<id>  a movie        s:<id>  a series        e:<id>:<season>:<episode>  one episode
//        c:m:<id>:<h>  or  c:e:<id>:<season>:<episode>:<h>   one copy (h = a short hash of its URL) as an alternative
//        browse:recent | browse:recentTv | browse:h:<m|s|a>:<row> (a curated row) | browse:g:<m|s|a|c<cat>>:<genre code> (one kind,
//        both, or a genre inside a category); the first refs by name (browse:genre:<name>, browse:genre:m|s:<name>,
//        browse:genre:c:<Category>:<name>) still answer
// Docs: https://kinotvapp.github.io/kino-plugins/

import { ensureFresh, step, status, importAhead, partsLeft, markRefreshDue, requestReinstall, hostScores } from "./catalog/sync.js";
import { FILE_TIMEOUT_MS } from "./catalog/release.js";
import { ensureTitle } from "./catalog/titlefile.js";
import { CATS, kindKey, merge } from "./catalog/lists.js";
import { isCat, isCode, nameOf, codeOfName } from "./genres.js";
import { exOf, matches, sorted, exploreTree, EX_MAX, DEFAULT as EX_DEFAULT } from "./explore.js";
import { wordmark, WORDMARK_ASPECT } from "./ui/brand.js";
import { cleanBytes, saveDescriptor, readBytes } from "./bytes.js";
import { isSupporter, enter, paywallView, KOFI, CAFECITO } from "./paywall.js";
import { makeStandardScreen } from "./std/index.js";
import { tgOpen, tgPlainHome, tgDecorate, tgHandle } from "./telegram.js";
import { supportNode, RESOLVER_REPO } from "./std/view.js";
import { LOGO, LOGO_ASPECT } from "./logo.js";
import { caps } from "./ui/caps.js";
import { navSection, isSection } from "./ui/shell.js";
import { HOME_TICK, HOME_RETRY, FILE_RETRY, isHomeTick, nextHomeGen, homeView } from "./ui/home.js";
import { offerPin, withPin } from "./ui/pin.js";
import { sectionTree } from "./ui/section.js";
import { menuView, fromOf } from "./ui/menu.js";
import { ensureCartelera, carteleraStale, readCartelera, carteleraRows } from "./data/cartelera.js";
import { readHome, loadHome, homeStale, fetchPreHome, preItem, learnLogos, logosWanted } from "./data/home.js";
import { isEs, MIN_GENRE, stored, hiddenSet, noteFailed, forgetFailed, bucketOf, recentBucket, unique, getAll, titles, yearOf, idsOf, genresOf, card, cards, HOME_ROW_NAMES, curatedRows, curatedSpecs, noteSeen, seenSpec, rowIds, genreNames, genreSpec, dress } from "./data/rows.js";

// ---- texts ----

const T = {
  es: {
    recent: "Películas agregadas a MegaVideo",
    recentTv: "Series agregadas a MegaVideo",
    episode: "Episodio",
    noStreams: "Este título no tiene una copia que cargue ahora.",
    copyGone: "Esta copia fue borrada del servidor. Elige otra.",
    cantLoad: "No pudimos cargar los enlaces de este título. Revisa tu conexión e inténtalo de nuevo.",
    needResolver: "Para reproducir, abre MegaVideo desde el menú e instala el motor de reproducción que te pedirá.",
    notFound: "No encontramos ese título.",
    notYet: "Este título todavía se está importando. Prueba en un momento.",
    gateIntro: "Películas y series de muchas fuentes en un solo catálogo.",
    preparing: (pct) => `Preparando el catálogo… ${pct} %`,
    preparingStart: "Preparando el catálogo…",
    retryLabel: "Reintentar",
    keepOpen: "Solo la primera vez: deja esta pantalla abierta mientras se prepara.",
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
    copyGone: "This copy was deleted from its server. Pick another one.",
    cantLoad: "We could not load this title's links. Check your connection and try again.",
    needResolver: "To play, open MegaVideo from the menu and install the playback engine it asks for.",
    notFound: "We could not find that title.",
    notYet: "This title is still being imported. Try again in a moment.",
    gateIntro: "Movies and series from many sources in a single catalog.",
    preparing: (pct) => `Preparing the catalog… ${pct} %`,
    preparingStart: "Preparing the catalog…",
    retryLabel: "Retry",
    keepOpen: "Only the first time: keep this screen open while it gets ready.",
    prepareFailed: "The catalog could not be prepared; try again",
    setupMissing: "Catalog not prepared",
    setupFailed: "We could not prepare the catalog. Check your connection and try again.",
    noSpace: "Free up space: MegaVideo needs about 500 MB free",
    status: (m, s) => `${m} movies, ${s} series`,
    lang: { E: "Spanish (Spain)", L: "Latin American Spanish", S: "Subtitled", O: "Original", "?": "Unknown" },
  },
};
const t = (k) => (isEs() ? T.es : T.en)[k];
/** A title the local catalog lacks: while the catalog imports (famili's Home is on show) it may just not be in yet. */
const notIn = (msg) => (status().ready && !status().importing
  ? kino.error("not_found", msg, { userMessage: t("notFound") })
  : kino.error("unavailable", msg, { userMessage: t("notYet") }));

function cfg(key, fallback) {
  try {
    const v = kino.config.get(key);
    return v === null || v === undefined || v === "" ? fallback : v;
  } catch { return fallback; }
}

// ---- the catalog ----

const PAGE = 20;
const HOME_GENRES = 8;
const SEARCH_PAGE = 100;
const SEARCH_PAGES = 3;
const MAX_TRIES = 6; // copies tried per play
const RESOLVE_MS = 20000; // Kino cuts resolve here, counted from its start
const TRY_BUDGET_MS = 10000; // the longest one copy can take: a copy is tried only while this much of RESOLVE_MS is left
const FORCE_MS = 4000; // the title file read again after every copy failed
const REFRESH_BEFORE_MS = RESOLVE_MS - FORCE_MS; // that read starts only before this, so it ends inside RESOLVE_MS
const FILE_OPEN_MS = 4000, FILE_FIRST_MS = 8000; // the title file at the start of resolve: with blocks stored, and with none
const MAX_HOME_ROWS = 20;
const TRIED_MAX = 12; // copies named in the error of a play that failed
const GENRE_SCAN = 60; // genre ids read at a time when a tab's "Ver todo" keeps one kind
const GENRE_SCANS = 10; // reads at most per page (a page may come short; its cursor goes on)

/** Kino's home: recent movies and series, a row per category, a row per genre (both kinds mixed), all ok first. */
export { widget } from "./widget.js";
export { trailer } from "./trailer.js";
/** Kino's byteSource: the parts of a file the resolver gave as bytes (src/bytes.js). */
export const read = (arg) => readBytes(arg);

const HOME_STEP_MS = 3000; // the catalog's own step inside Kino's home call (Kino gives it 20 s; the person's Home waits for it)
const HOME_STEP_EVERY_MS = 60 * 1000; // at most once a minute: Kino's Home asks again on every visit

/**
 * Interim (this plugin declares no job): every time Kino loads its Home, a short step applies what famili published
 * since (the daily changes are a few KB to a few hundred), so the catalog keeps up without the person opening MegaVideo. Only on a
 * complete catalog: the first install's base is the screen's (or setup's) work, and this call would hold it up for its whole 20 s on a
 * slow TV. Never throws: the rows come anyway.
 */
export async function homeStep(now = Date.now()) {
  try {
    if (!status().ready) return false;
    const last = Number(kino.storage.get("homeStepAt")) || 0;
    if (now - last < HOME_STEP_EVERY_MS && now >= last) return false;
    kino.storage.set("homeStepAt", now);
    const deadline = Date.now() + 12000; // downloads end by this (Kino cuts the home call at 20 s); the step's work stops at HOME_STEP_MS
    let tried = false;
    try { await ensureFresh({ deadline }); tried = true; } catch { /* offline: the stored index goes on */ }
    await step({ budgetMs: HOME_STEP_MS, indexTried: tried, deadline });
    return true;
  } catch (e) {
    try { kino.log("home step failed: " + ((e && (e.code || e.message)) || e)); } catch { /* no log */ }
    return false;
  }
}

export async function home() {
  // No welcome gate: Kino's Home has the titles from the install on. With no catalog yet they come from La cartelera's small file,
  // and the catalog starts coming in behind the answer.
  if (!status().ready) {
    importAhead();
    const d = carteleraStale() ? await ensureCartelera() : readCartelera();
    const rows = carteleraRows(d, hiddenSet(), isEs());
    if (rows.length) return rows.slice(0, MAX_HOME_ROWS);
  }
  await homeStep();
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
  // the hero is the first item with a backdrop: the curated rows' first (trending leads), then the others, the person's history last
  const rank = (r) => (r.id.startsWith("home.") ? 0 : r.id === "seen" ? 2 : 1);
  const first = [...rows].sort((a, b) => rank(a) - rank(b)).flatMap((r) => r.items).find((i) => i.backdrop);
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
  if (!status().ready) return []; // searched only once the whole catalog is in (the screen shows "Preparando catálogo")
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
  const kind = r.kind === "s" ? "s" : "m";
  let m = await titleOf(r.id, kind);
  if (!m) {
    // not imported yet: answer from famili's Home card, if it has one
    const c = preItem(ref);
    if (!c) {
      await ensureTitle(r.id, { timeoutMs: FILE_FIRST_MS });
      m = await titleOf(r.id, kind);
      if (m) return { ...info(m), ...(m.o && m.o !== m.t ? { originalTitle: m.o } : {}) };
      throw notIn("not in catalog: " + ref);
    }
    return Object.fromEntries(Object.entries({ title: c.title, poster: c.poster, backdrop: c.backdrop, year: c.year, ids: c.ids }).filter(([, v]) => v !== undefined && v !== null));
  }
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
  let m = await titleOf(r.id, "s");
  if (!m) {
    await ensureTitle(r.id, { timeoutMs: FILE_FIRST_MS });
    m = await titleOf(r.id, "s");
    if (!m) throw notIn("series not in catalog: " + r.id);
  }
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
/**
 * A Subtitulado ZappTV copy's Spanish subtitles (owner, 2026-12-03): famili marks "S" only the ".../movie/<id>/<q>p/index.m3u8"
 * copies whose /movie/<id>/subtitles/Spanish.vtt it found; null for any other layout.
 */
const zappSubs = (url) => (/^https:\/\/[^/]+\/movie\/[^/]+\/\d{3,4}p\/index\.m3u8$/i.test(String(url))
  ? String(url).replace(/\/\d{3,4}p\/index\.m3u8$/i, "/subtitles/Spanish.vtt?v=1") : null);
/** Copies named after this plugin instead of their host (owner, 2026-12-02: ZappTV's direct copies read "MegaVideo"). */
const OWN_HOSTS = new Set(["zapptv"]);
/** "Latino · Voe · 1080p": the language ("?" unknown), the site, the quality when known. */
const label = (sv) => {
  const L = (isEs() ? T.es : T.en).lang;
  return [L[sv[1]] || L["?"], OWN_HOSTS.has(sv[5]) ? "MegaVideo" : hostName(sv[5]), qualityOf(sv[2])].filter(Boolean).join(" · ");
};

/** A short stable hash of a URL (FNV-1a, 32 bits, hex): names a copy inside its title or episode. */
function hash(url) {
  let h = 0x811c9dc5;
  for (let i = 0; i < url.length; i++) { h ^= url.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(16).padStart(8, "0");
}

/**
 * The preferred language first, then Latino > Castellano > Subtitulado, then the faster (kbps), then the host that played more often lately (the index's `hosts`, famili's
 * share of plays that worked: most copies have no measured speed), then the better quality; the catalog's order breaks ties.
 */
function ranked(list) {
  const pref = String(cfg("audio", "L"));
  const speed = (sv) => (typeof sv[3] === "number" ? sv[3] : -1);
  let hs = {};
  try { hs = hostScores(); } catch { /* no index: the old order */ }
  const host = (sv) => (typeof hs[sv[5]] === "number" ? hs[sv[5]] : 0.5);
  const lang = (sv) => ({ L: 3, E: 2, S: 1 })[sv[1]] || 0; // Subtitulado usually has burned-in subtitles: last unless preferred
  return list
    .map((sv, at) => ({ sv, at }))
    .sort((a, b) => Number(b.sv[1] === pref) - Number(a.sv[1] === pref) || lang(b.sv) - lang(a.sv) || speed(b.sv) - speed(a.sv) || host(b.sv) - host(a.sv) || (b.sv[2] || 0) - (a.sv[2] || 0) || a.at - b.at)
    .map((x) => x.sv);
}

/**
 * Every server of a movie (key "s") or of an episode (key "S.E"), from the title's stored blocks, read from its file first
 * when the stored ones are not current; null: no such title. A title with no blocks that cannot be downloaded throws.
 */
async function serversOf(id, kind, key) {
  let m = await titleOf(id, kind);
  const have = m && (Number(kind === "s" ? m.eb : m.vb) || 0) > 0;
  const got = await ensureTitle(id, { timeoutMs: have ? FILE_OPEN_MS : FILE_FIRST_MS });
  if (got === "updated" || !m) m = await titleOf(id, kind);
  if (!m) return null;
  if (got === "missing") throw kino.error("unavailable", "title file missing: " + id, { userMessage: t("cantLoad") });
  return blocksOf(m, id, kind, key);
}

/** The servers in a title's stored blocks. */
async function blocksOf(m, id, kind, key) {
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
  // ZappTV: static HLS without a token, the resolver does not know it: played as it is
  if (sv[5] === "zapptv") {
    const subs = sv[1] === "S" ? zappSubs(sv[0]) : null;
    return { stream: { url: sv[0], mime: "application/vnd.apple.mpegurl", headers: sv[4] ? { Referer: sv[4] } : {}, expiresInSeconds: 3600,
      ...(subs ? { subtitles: [{ lang: "es", url: subs, format: "vtt", label: "Español" }] } : {}) } };
  }
  let res;
  try { res = await kino.plugins.call("resolver", "resolve", { url: sv[0], referer: sv[4] || null }); }
  catch (e) {
    if (e && e.code === "provider_missing") throw resolverMissingError();
    // the call did not get an answer (the resolver itself never throws for a link): timeout, or failed (offline, busy, limited)
    return { state: e && e.code === "timeout" ? "timeout" : "failed" };
  }
  const s = (res && Array.isArray(res.streams) ? res.streams : []).find((x) => x && x.url && (x.kind !== "bytes" || cleanBytes(x.bytes)));
  // dead only when the resolver says so (res.error "dead"); any other empty answer (needs_browser, an unknown failure) is just failed
  if (!s) return { state: res && res.error === "dead" ? "dead" : "failed" };
  const headers = {};
  if (s.referer) headers.Referer = s.referer;
  if (Array.isArray(s.headers)) { for (const h of s.headers) if (h && h.name) headers[h.name] = String(h.value); }
  else if (s.headers && typeof s.headers === "object") Object.assign(headers, s.headers);
  if (s.kind === "bytes") {
    // the file plays through Kino's byteSource: the plugin's `read` serves it from the parts (the descriptor waits in storage)
    try {
      const b = cleanBytes(s.bytes);
      return { stream: { source: "plugin", handle: saveDescriptor({ ...b, headers }), size: b.size, mime: b.mime } };
    } catch { return { state: "failed" }; }
  }
  const subtitles = (Array.isArray(res.subtitles) ? res.subtitles : []).filter((x) => x && x.lang && x.url);
  return { stream: { url: s.url, mime: s.kind === "hls" ? "application/x-mpegURL" : "video/mp4", headers, expiresInSeconds: 3600, ...(subtitles.length ? { subtitles } : {}) } };
}

/** ZappTV servers with several qualities: one more copy per lower quality, the URL's last `/<n>p/` folder swapped. */
function withQualities(list) {
  const out = [...list];
  const urls = new Set(list.map((sv) => sv[0]));
  for (const sv of list) {
    if (sv[5] !== "zapptv") continue;
    const at = sv[0].search(/\/\d+p\/(?!.*\/\d+p\/)/);
    if (at < 0) continue;
    for (const [bit, q] of QUALITY) {
      const url = sv[0].slice(0, at) + "/" + q + sv[0].slice(at).replace(/^\/\d+p/, "");
      if (!((Number(sv[2]) || 0) & bit) || urls.has(url)) continue;
      urls.add(url);
      out.push([url, sv[1], bit, sv[3], sv[4], sv[5]]);
    }
  }
  return out;
}

/** One copy's stream; throws when it does not play. */
async function play(sv) {
  const r = await tryCopy(sv);
  if (r.stream) return r.stream;
  throw kino.error(r.state === "dead" ? "not_found" : "unavailable", "copy " + r.state); // not_found = the resolver says it is deleted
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
 * No copy loaded: `tried` are the copies that were tried and how they ended, for Kino to report (an app that does not read
 * it ignores it: kino.error takes only `userMessage` from its options).
 */
const noCopy = (s, tried) => kino.error("not_found", "no copy loaded for " + s, { userMessage: t("noStreams"), ...(tried && tried.length ? { tried } : {}) });

export async function resolve(ref) {
  // No welcome gate here: a title opened from Kino's own pages (Continuar viendo, other plugins) plays right away.
  // Every step starts only if the time left (of RESOLVE_MS, from t0) covers its longest run: the title file, each copy, the forced read.
  const t0 = Date.now();
  const left = () => RESOLVE_MS - (Date.now() - t0);
  const s = String(ref || "");
  const p = parsePlay(s);
  if (!p) throw kino.error("not_found", "bad ref: " + s, { userMessage: t("notFound") });
  const all0 = await serversOf(p.id, p.kind, p.key);
  const all = all0 && withQualities(all0);
  if (!all) throw notIn("not in catalog: " + s);
  if (p.copy) {
    const sv = all.find((x) => hash(x[0]) === p.copy);
    if (!sv) throw kino.error("not_found", "copy gone: " + s, { userMessage: t("notFound") });
    try { const stream = await play(sv); if (p.kind === "m") forgetFailed(p.id); noteSeen(p); return stream; } catch (e) {
      if (missing(e)) throw e;
      if (e && e.code === "not_found") throw kino.error("not_found", "copy dead", { userMessage: t("copyGone") });
      throw kino.error("unavailable", "copy failed", { userMessage: t("noStreams") });
    }
  }
  const failed = new Set(); // URLs that did not play, in either round
  const dead = new Set(); // URLs the resolver said are dead
  const tried = [];
  // One round over the copies of `now` that no earlier round tried; the winner's answer, or null.
  const round = async (now) => {
    const list = ranked(now);
    for (const sv of list.filter((x) => !tried.some((y) => y.url === x[0])).slice(0, MAX_TRIES)) {
      if (left() < TRY_BUDGET_MS) break;
      const r = await tryCopy(sv);
      if (!r.stream) { failed.add(sv[0]); if (r.state === "dead") dead.add(sv[0]); tried.push({ url: sv[0], referer: sv[4] || null, state: r.state }); continue; }
      if (p.kind === "m") forgetFailed(p.id);
      noteSeen(p);
      // the copies that failed here go last, so Kino does not try known-dead ones first
      const rest = list.filter((x) => x !== sv);
      const order = [...rest.filter((x) => !failed.has(x[0])), ...rest.filter((x) => failed.has(x[0]))];
      // the copy that plays gets its name too: without it Kino shows "Opción 1" next to the named alternatives
      return { ...r.stream, label: r.stream.label || label(sv), alternatives: order.map((x) => ({ label: label(x), ref: copyRef(p, x) })) };
    }
    return null;
  };
  const won = await round(all);
  if (won) return won;
  // Every copy failed (or none is listed): the title's links may have changed, so its file is read again, if the time left
  // covers it. Reaching a host with a valid file is also the proof that the phone is online.
  let now = all, reached = false;
  if (left() >= FORCE_MS) {
    const got = await ensureTitle(p.id, { force: true, timeoutMs: FORCE_MS });
    reached = got === "fresh";
    if (got === "updated") {
      reached = true;
      try { now = withQualities((await serversOf(p.id, p.kind, p.key)) || []); } catch { now = []; }
      const again = await round(now);
      if (again) return again;
    }
  }
  // A movie is hidden for a week only when every copy answered dead (never a timeout, the network or a limit) and the forced
  // read reached a host: offline, the resolver too answers "dead" for a host it cannot reach.
  if (reached && p.kind === "m" && tried.length && tried.every((x) => x.state === "dead") && now.every((sv) => dead.has(sv[0]))) noteFailed(p.id);
  throw noCopy(s, tried.slice(0, TRIED_MAX));
}

/** Kino calls it when a title page stays open: the title's links are downloaded now, so `resolve` finds them stored. Never throws. */
export async function prepare(ref) {
  try {
    const p = parsePlay(String(ref || ""));
    if (p) await ensureTitle(p.id, { timeoutMs: FILE_FIRST_MS });
  } catch { /* the play will try again */ }
}

// ---- screen: the resolver gate (std), the catalog gate and the tabs ----

const CATCHUP_MS = 2500; // the screen's timer while the catalog catches up with the changes
const EVENT_MS = 17000; // an event's work ends by this long after it starts (Kino cuts it at 20 s)
const CHAIN_MS = 1500; // a gate step this quick (a download) is followed by another in the same event
const RETRY_MAX = 30; // ticks a failing import waits at most before it tries again (backoff: 1, 2, 4... ticks)
const IMPORT_POLL_MS = 100; // how often a catch-up step looks at Kino's import while it waits for it
const WELCOME_BUDGET_MS = 500; // the welcome's: a tap on Ingresar waits behind it, and Kino goes on with the part by itself
const CATCHUP_BUDGET_MS = 3000; // a catch-up step's own budget: the person's taps wait behind it on the screen's worker

let std = null;
/**
 * std's screen: the Cine UI draws every catalog screen itself (src/ui), so std is only the resolver's install gate and the Settings
 * page (and its events: openSettings, back). It has no tabs of its own to load.
 */
function standard() {
  if (std) return std;
  return (std = makeStandardScreen({ kino, name: "MegaVideo", logo: LOGO, logoAspect: LOGO_ASPECT, needsResolver: true, hasSettings: true }));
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
function gateView(state, device, phase, steady = false) {
  const children = [
    { type: "Image", key: "gateMark", url: wordmark(), aspect: WORDMARK_ASPECT, fit: "contain", h: 48, w: 160, alt: "MegaVideo", altEn: "MegaVideo" },
    { type: "Text", key: "gateIntro", text: T.es.gateIntro, textEn: T.en.gateIntro, style: "p", color: "muted", textAlign: "center" },
  ];
  if (phase === "syncing") {
    const p = Math.min(1, Math.max(0, Number(state.progress) || 0));
    const pct = Math.floor(p * 100);
    // until the first import progress the bar is indeterminate (a download has no percentage), with the step's own line
    const bar = p > 0
      ? { type: "LinearProgressIndicator", key: "gateBar", value: p, labelText: T.es.preparing(pct), labelTextEn: T.en.preparing(pct) }
      : { type: "LinearProgressIndicator", key: "gateBar", labelText: T.es.preparingStart, labelTextEn: T.en.preparingStart };
    children.push({ type: "Card", key: "gateCard", variant: "filled", children: [{ type: "Column", key: "gateCardIn", padding: 16, gap: 12, children: [
      bar,
      ...(state.label ? [{ type: "Text", key: "gateLabel", text: String(state.label), style: "caption", color: "muted", textAlign: "center" }] : []),
    ] }] });
    children.push({ type: "Text", key: "gateKeep", text: T.es.keepOpen, textEn: T.en.keepOpen, style: "caption", color: "muted", textAlign: "center" });
    // Retry stays while it prepares (a timer Kino switched off shows no failure), but quiet, at the bottom
    children.push({ type: "TextButton", key: "gateRetry", labelText: T.es.retryLabel, labelTextEn: T.en.retryLabel, onPressed: "download" });
  } else {
    if (state.noSpace) children.push({ type: "Text", key: "gateNoSpace", text: T.es.noSpace, textEn: T.en.noSpace, style: "p", textAlign: "center" });
    children.push({ type: "ElevatedButton", key: "gateRetry", labelText: T.es.retryLabel, labelTextEn: T.en.retryLabel, onPressed: "download" });
    children.push(supportNode(device));
  }
  const tree = { type: "Scaffold", appBar: gateBar(), body: { type: "Column", key: "gate", mainAxisAlignment: "center", crossAxisAlignment: "center", padding: 32, gap: 32, children } };
  return phase === "syncing" ? { ...tree, every: [{ ms: 1000, event: tickEvent(state), ...(steady ? { steady: true } : {}) }] } : tree;
}

/**
 * The screen once the gates are past: std's own page for the resolver gate and Settings; every catalog screen is a Cine section
 * (src/ui/section.js: the home, the kinds, the categories, Seguir viendo; src/ui/menu.js: the menu), a pure view of the home data
 * that the homeTick event loads.
 */
async function catalogView(c, settings) {
  if (settings || !(c.installed && c.installed[RESOLVER_REPO])) return standard().screen(c);
  // a section name that is none (a stale state) is the first section, never a loading screen with no end
  const section = isSection((c.state || {}).section) ? c.state.section : "home";
  if (section === "menu") return menuView(c);
  const st = c.state || {};
  try {
    const data = readHome();
    // what the data was read from changed meanwhile (a play wrote the history, a title was hidden): the screen asks for it again, once
    // (not after a failed read: its Retry banner is there)
    const stale = data && !st.homeLoad && !st.homeFailed && !st.importing && homeStale(); // while importing the catalog moves every tick: the end of the import reloads it
    return sectionTree(stale ? { ...c, state: { ...st, homeLoad: true } } : c, data, section);
  } catch (e) {
    if (section !== "home") throw e;
    try { kino.log("Inicio failed: " + ((e && (e.code || e.message)) || e)); } catch { /* no log */ }
    // the design's failure page, never a blank screen: without the kept file when that is what breaks it
    const failed = { ...c, state: { ...st, homeFailed: true } };
    try { return homeView(failed, null); } catch { return homeView(failed, null, { file: false }); }
  }
}

/**
 * A "nav.<section>" event: Explorar is its own route, the others pick a section (the data of every section is the home's, read
 * again when it is stale). From a pushed page (Explorar, Ajustes) a section also pops it.
 */
async function navigate(ev, section) {
  const state = (ev && ev.state) || {};
  const route = ev && ev.route && (ev.route.name === "explore" || ev.route.name === "settings") ? ev.route.name : null;
  // the section under a pushed Explorar is the one it came from (never the menu): popping Explorar lands there
  const under = state.section === "menu" ? fromOf(state) : fromOf({ from: state.section });
  if (section === "explore") return route === "explore" ? { state: {} } : { route: { push: "explore" }, state: { ex: exState(state), section: under } };
  // the menu remembers where it was opened (Back returns there); from Explorar that is the section under it
  const from = under;
  // opening Inicio again asks again for a file that failed
  const out = { state: { section, homeLoad: homeStale(), homeLogo: logosWanted(), homeFailed: false, ...(section === "home" ? { carTried: false } : {}), ...(section === "menu" ? { from } : {}) } };
  return route ? { ...out, route: { pop: true } } : out;
}

/** PURE VIEW: only from `state` (Kino forbids network or data access here); screenEvent loads everything. */
export async function screen(arg) {
  const c = arg && typeof arg === "object" ? arg : {};
  const device = c.device || "phone";
  const state = c.state || {};
  const settings = c.route && c.route.name === "settings";
  // the first import goes on while the person reads the welcome
  if (!settings && !isSupporter()) return partsLeft() && !state.aheadDone ? { ...paywallView(c), every: { ms: 1000, event: "ahead", ...(caps(c).steadyTimers ? { steady: true } : {}) } } : paywallView(c);
  // Once the resolver is there, the catalog has to be prepared before anything can be listed.
  if (c.installed && c.installed[RESOLVER_REPO] && !settings) {
    if (state.syncing) return gateView(state, device, "syncing", caps(c).steadyTimers);
    if (state.syncFailed) return gateView(state, device, "failed");
  }
  const inExplore = c.route && c.route.name === "explore" && (!c.installed || c.installed[RESOLVER_REPO]) && !state.syncing && !state.syncFailed;
  const drawn = inExplore ? await exView(c) : await catalogView(c, settings);
  // Telegram (owner's switch, src/telegram.js): the floating button and the welcome pop-up on the home section only
  const onHome = !inExplore && !settings && !!(c.installed && c.installed[RESOLVER_REPO]) && (isSection(state.section) ? state.section : "home") === "home";
  const tree = onHome ? withPin(tgDecorate(drawn, c), state) : drawn;
  // A usable catalog with changes still to apply: the rows are on show and a timer applies them, one step at a time. It runs on
  // Explorar and Settings too: the import must not pause there.
  if (state.catchUp && c.installed && c.installed[RESOLVER_REPO] && tree && typeof tree === "object") {
    const own = { ms: state.importing ? 1000 : CATCHUP_MS, event: "catchUp", ...(caps(c).steadyTimers ? { steady: true } : {}) }; // Kino's floor is 1 s; steady: it rests max(ms, took/4) instead of 2x a slow tick
    const std = tree.every ? (Array.isArray(tree.every) ? tree.every : [tree.every]) : [];
    // lifecycle.ready: the first step runs once the rows are drawn, not a timer (and a slow first render) later
    const ready = caps(c).lifecycle && !(tree.lifecycle && tree.lifecycle.ready) ? { lifecycle: { ...tree.lifecycle, ready: "catchUp" } } : {};
    return { ...tree, every: [...std, own], ...ready };
  }
  return tree;
}

const pctNow = () => Math.min(99, Math.floor(progressNow() * 100));
/** The state's import flags: the label on the tabs while the base is still coming in. */
const importFlags = () => { const s = status(); return s.importing || !s.ready ? { importing: true, importPct: pctNow(), importTitles: s.cursor, importTotal: s.total } : { importing: false, importPct: 100 }; };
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

const EX_CANDIDATES = 1500; // titles read at most to answer one set of filters (a grid shows 500: the rest tells "more than 500" and fills the order)
const EX_UNFILTERED = 750; // newest of each kind when nothing narrows the list (both kinds fit in EX_CANDIDATES)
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
  return exploreTree({ ex, genres: exGenres(), items: have ? sorted(exMemo.recs, ex.o).slice(0, ex.n).map(card) : null, total: have ? exMemo.total : 0, ctx: c });
}

/** The filter events: each sets one filter and starts the list over. */
const EX_EVENTS = {
  exKind: (ex, v) => ({ ...ex, k: v }), exCat: (ex, v) => ({ ...ex, c: v === "all" ? 0 : Number(v) }), exGenre: (ex, v) => ({ ...ex, g: v === "all" ? 0 : Number(v) }),
  exYear: (ex, v) => ({ ...ex, y: v === "all" ? "" : v }), exLang: (ex, v) => ({ ...ex, l: v === "all" ? "" : v }), exOk: (ex, v) => ({ ...ex, v: v ? 1 : 0 }),
  exOrder: (ex, v) => ({ ...ex, o: v }), exClear: (ex) => ({ ...EX_DEFAULT, o: ex.o }),
};

const progressNow = () => { const s = status(); return s.total ? Math.min(1, s.cursor / s.total) : 0; };

/** The catalog is ready: the flags of the step, and the home data to be read when it is not in (or is stale). */
function ready(ev, extra = {}) {
  return { state: { ...extra, ready: true, ...(homeStale() ? { homeLoad: true } : {}), homeLogo: logosWanted(), homeFailed: false, carTried: false } };
}

export async function screenEvent(ev) {
  const raw = ev && (ev.name != null ? ev.name : ev.event);
  const name = isTick(raw) ? "syncTick" : isHomeTick(raw) ? HOME_TICK : raw;
  try {
    switch (name) {
      case "pwKofi":
      case "pwCafecito": // voluntary support: the site opens through Kino's link sheet
        return { go: { url: { href: name === "pwKofi" ? KOFI : CAFECITO, title: "MegaVideo" } } };
      case "ahead": // the welcome's timer, Kino's parts only (a tap on Ingresar waits behind a tick): it ends with them, or with a failure
        try { await step({ partsOnly: true, budgetMs: WELCOME_BUDGET_MS, pollMs: IMPORT_POLL_MS, deadline: Date.now() + EVENT_MS }); } catch { return { state: { aheadDone: 1 } }; }
        return partsLeft() ? null : { state: { aheadDone: 1 } };
      case "pwEnter": // no payment required (owner's decision, 2026-12-02): the welcome is only an invitation
        if (!isSupporter()) enter();
        return screenEvent({ ...ev, name: "open", tgAfterPaywall: true }); // the Telegram welcome waits for a later opening
      case "tgJoin": // the Telegram welcome's picture or Join
        return tgHandle(ev);
      case "searchWait": {
        const s = status();
        const pct = Math.min(99, s.total ? Math.floor((s.cursor / s.total) * 100) : 0);
        return { toast: { text: `Espera a que termine de importarse el catálogo (${pct} %). La búsqueda se activa al terminar.`, textEn: `Wait for the catalog to finish importing (${pct} %). Search turns on when it finishes.`, role: "info" } };
      }
      case "open": {
        if (!isSupporter()) return { state: { ready: true }, focus: "pwEnter" }; // the welcome: the TV opens on Ingresar, not on the Close
        // No catalog (or an import in flight) and no Home to draw (not even famili's): the gate prepares it, with no tap needed.
        // A catalog the person can already use (even with the base still coming in): its rows at once, all local; the catchUp
        // timer reads the index, takes in changes and finishes the import.
        const opened = !status().usable && !(await fetchPreHome()) ? { state: { ready: true, syncing: true, syncFailed: false, progress: progressNow() } }
          : ready(ev, { syncing: false, catchUp: true, ...importFlags() });
        // The owner's Telegram switch (the home's floating button). The welcome is drawn in place of the home (tgDecorate) and marked seen only
        // on a tap, so it may come on any plain opening once the paywall is passed, never in the one that just passed it.
        const plain = !ev.tgAfterPaywall && tgPlainHome(ev);
        const out = await tgOpen(opened, ev, { id: "megavideo", allowWelcome: plain });
        return plain ? offerPin(out, ev) : out;
      }
      case "refreshCatalog": // the Reload button: the person picks what it does
        if (!status().usable) return { toast: { text: "El catálogo todavía se está preparando.", textEn: "The catalog is still being prepared.", role: "info" } };
        return { dialog: { title: "Recargar catálogo", titleEn: "Reload catalog",
          body: "Actualizar trae solo lo nuevo, en segundos.\n\nRecargar todo borra el catálogo de este aparato y lo vuelve a importar completo: tarda unos minutos. Úsalo si algo se ve mal o falta.",
          bodyEn: "Update brings only what is new, in seconds.\n\nReload all deletes this device's catalog and imports it whole again: it takes a few minutes. Use it when something looks wrong or is missing.",
          buttons: [
            { label: "Actualizar", labelEn: "Update", event: "refreshNew", variant: "primary" },
            { label: "Recargar todo", labelEn: "Reload all", event: "refreshAll", variant: "secondary" },
            { label: "Cancelar", labelEn: "Cancel", variant: "text" }] } };
      case "refreshAll": // the gate's ticks install the base again (the catalog on hand stays until its first part is in)
        if (!status().usable) return {};
        requestReinstall();
        return { state: { syncing: true, syncFailed: false, noSpace: false, catchUp: false, syncGen: int(ev && ev.state && ev.state.syncGen) + 1 },
          toast: { text: "Recargando todo el catálogo…", textEn: "Reloading the whole catalog…", role: "info" } };
      case "refreshNew": { // only what changed: the index is read on the next tick and the catch-up ticks apply it
        if (!status().usable) return {};
        try { markRefreshDue(); } catch { /* storage refused: the tick still reads a stale index */ }
        return { state: { catchUp: true, retry: 0, wait: 0, refreshing: true },
          toast: { text: "Buscando cambios del catálogo…", textEn: "Looking for catalog changes…", role: "info" } };
      }
      case "catchUp": {
        // Only a catalog that went away (a new base cleared it) sends the person back to the gate.
        const gate = (label) => ({ state: { syncing: true, syncFailed: false, catchUp: false, progress: progressNow(), ...(label ? { label } : {}) } });
        if (!status().usable && !readHome()) return gate();
        const st = (ev && ev.state) || {};
        // the flags, and the home data read again when the import ends (it was read from a partial catalog) or when what it was read
        // from changed meanwhile (a new curated file the tick took in)
        const flags = () => { const f = importFlags(); return (st.importing && !f.importing) && homeStale() ? { ...f, homeLoad: true } : f; };
        const done = () => ({ ...flags(), ...(!status().importing && homeStale() ? { homeLoad: true } : {}) }); // mid-import the catalog moves every tick: flags() asks once at the end (accepted limit: a play or a hide during the import refreshes the Home rows only when it ends, not mid-import)
        // a failing import waits (1, 2, 4... ticks) before it tries again, and never gives up while the base is still coming in
        if (int(st.wait) > 0) return { state: { catchUp: true, wait: int(st.wait) - 1, ...flags() } };
        const deadline = Date.now() + EVENT_MS;
        try {
          let tried = false; // one index read per tick at most: ensureFresh reads it when stale or owed, then step does not
          try { await ensureFresh({ deadline }); tried = true; } catch (e) { try { kino.log("refresh failed: " + ((e && (e.code || e.message)) || e)); } catch { /* no log */ } }
          const seq = kino.storage.get("seq");
          // once the rows are on show a step is short (3 s) and alone: the person's taps wait behind it
          const r = await step({ budgetMs: CATCHUP_BUDGET_MS, pollMs: IMPORT_POLL_MS, indexTried: tried, deadline });
          if (!status().usable && !readHome()) return gate(r.label); // the step started a new base and there is no Home to show: the gate's ticks finish it
          // the Reload button found changes still to apply: the line on top says so until they are in
          if (!r.done) return { state: { catchUp: true, retry: 0, wait: 0, ...done(), ...(st.refreshing ? { refreshing: true, updating: true, refreshed: st.refreshed || kino.storage.get("seq") !== seq } : {}) } };
          // the Reload button's answer, once the catch-up is over
          const said = (changed) => (st.refreshing ? { toast: changed
            ? { text: "Catálogo actualizado.", textEn: "Catalog updated.", role: "success" }
            : { text: "Ya tienes la última versión del catálogo.", textEn: "You already have the latest catalog.", role: "info" } } : {});
          if (kino.storage.get("seq") === seq && !st.refreshed) return { state: { catchUp: false, retry: 0, wait: 0, refreshing: false, updating: false, ...done() }, ...said(false) };
          // changes were applied: the loaded rows are read again, so the new titles show without reopening
          return { state: { catchUp: false, retry: 0, wait: 0, refreshing: false, refreshed: false, updating: false, ...flags(), homeLoad: true }, ...said(true) };
        } catch (e) {
          try { kino.log("catchUp failed: " + ((e && (e.code || e.message)) || e)); } catch { /* no log */ }
          if (status().importing || !status().ready) {
            const retry = int(st.retry) + 1;
            return { state: { catchUp: true, retry, wait: Math.min(RETRY_MAX, 2 ** (retry - 1)), ...flags() } };
          }
          return { state: { catchUp: false, refreshing: false, updating: false, ...flags() },
            ...(st.refreshing ? { toast: { text: "No se pudo actualizar el catálogo. Revisa tu conexión.", textEn: "Could not update the catalog. Check your connection.", role: "error" } } : {}) };
        }
      }
      case "download": // Retry: a new timer name, so a timer Kino switched off ticks again
        return { state: { syncing: true, syncFailed: false, noSpace: false, syncGen: int(ev && ev.state && ev.state.syncGen) + 1 } };
      case "syncTick": {
        let r;
        try { r = await stepChain(); } catch (e) {
          try { kino.log("syncTick failed: " + ((e && (e.code || e.message)) || e)); } catch { /* no log */ }
          // the rows can already be drawn (part 1 is in): the catch-up goes on, with its own retries
          if ((status().usable || readHome()) && !(e && e.code === "no_space")) return ready(ev, { syncing: false, syncFailed: false, progress: progressNow(), catchUp: true, ...importFlags() });
          const noSpace = !!(e && e.code === "no_space");
          const toast = noSpace ? { text: T.es.noSpace, textEn: T.en.noSpace, role: "error" } : { text: T.es.prepareFailed, textEn: T.en.prepareFailed, role: "error" };
          return { state: { syncing: false, syncFailed: true, noSpace }, toast };
        }
        // The gate ends once the base is in (the catalog is usable); the changes still pending go on behind the rows.
        if (!r.done && !status().usable && !readHome()) return { state: { syncing: true, progress: r.progress, label: r.label } };
        return ready(ev, { syncing: false, syncFailed: false, progress: status().ready ? 1 : progressNow(), catchUp: !r.done, ...importFlags() });
      }
      case "exLoad":
        return exPatch(exState(ev && ev.state));
      case "exMore": {
        const ex = exState(ev && ev.state);
        return { state: { ex: { ...ex, n: Math.min(EX_MAX, ex.n + 60) } } };
      }
      case "close_screen":
        return { close: true };
      case HOME_TICK: {
        // cartelera.json.gz comes in beside the home, never before it; a tick that was only for it ends here
        const st = (ev && ev.state) || {};
        const w = {};
        let car = null;
        if (!st.carTried && carteleraStale()) {
          car = ensureCartelera();
          w.carTried = true;
          if (!st.homeLoad && !st.homeLogo && readHome() && !homeStale()) { await car; return { state: w }; }
        }
        // a tick with nothing to load only learns logos from TMDB (a few per tick)
        if (st.homeLogo && !st.homeLoad && readHome() && !homeStale()) { const homeLogo = await learnLogos(); await car; return { state: { ...w, homeLogo } }; }
        try { await loadHome(); await car; return { state: { ...w, homeLoad: false, homeFailed: false, homeLogo: logosWanted() } }; } catch (e) {
          try { kino.log("home failed: " + ((e && (e.code || e.message)) || e)); } catch { /* no log */ }
          return { state: { ...w, homeLoad: false, homeFailed: true } };
        }
      }
      case FILE_RETRY: // a new timer name, as for Retry; carTried off makes the next tick ask for the file
        return { state: { carTried: false, homeGen: nextHomeGen(ev && ev.state) } };
      case HOME_RETRY:
        return { state: { homeLoad: true, homeFailed: false, carTried: false, homeGen: nextHomeGen(ev && ev.state) } };
      default:
        if (name === "nav" && typeof ev.value === "string") return screenEvent({ ...ev, name: "nav." + ev.value }); // the TV's tabs
        if (navSection(name)) return navigate(ev, navSection(name));
        if (typeof name === "string" && name.startsWith("carDay.")) return { state: { carDay: name.slice(7) } };
        if (typeof name === "string" && Object.hasOwn(EX_EVENTS, name)) {
          const v = ev && ev.value !== undefined ? ev.value : ev && ev.arg;
          const ex = exOf(EX_EVENTS[name](exState(ev && ev.state), typeof v === "boolean" ? v : String(v == null ? "all" : v)), exGenres());
          return exPatch({ ...ex, n: 60 });
        }
        return (await standard().screenEvent(ev)) || {};
    }
  } catch (e) {
    try { kino.log("screenEvent " + name + " failed: " + ((e && (e.code || e.message)) || e)); } catch { /* no log */ }
    // A failed `open` shows the home's Retry banner (no timer would ever load it otherwise).
    if (name === "open" || name === "syncTick") return { state: { ready: true, syncing: false, homeLoad: false, homeFailed: true } };
    return { state: { ready: true, syncing: false } };
  }
}

// ---- setup (apiVersion 30): Kino drives the same step the gate does ----

/** Cheap, unattended (also at app start): ready = there is something to draw, the catalog or a small Home file. */
export async function setupStatus() {
  await null;
  const s = status();
  // Kino holds every call to the plugin until this says ready: the catalog is usable once part 1 is in (the rest comes in
  // behind the screen's rows)
  // La cartelera (~30 KB, the file home() draws from) is brought here on a new install, so Kino's Home asks for rows without the
  // person opening MegaVideo; offline, not ready, and asked again at the next app start.
  if (s.usable || readHome() || readCartelera() || (await ensureCartelera())) return { ready: true }; // the import goes on behind it
  const T2 = isEs() ? T.es : T.en;
  const out = { ready: false, label: s.noSpace ? T2.noSpace : s.importing ? T2.preparing(Math.floor(progressNow() * 100)) : T2.setupMissing };
  if (s.importing && s.total) out.progress = progressNow();
  return out;
}

/** One bounded step (under 20 s) of the same work: download, open, import, then the changes. */
export async function setupRun() {
  // famili's Home first: with it the screen opens at once and the catalog imports behind its rows
  if (!status().usable && (await fetchPreHome())) return { done: true, progress: 1 };
  let r;
  try { r = await step({ waitMs: 1000 }); } catch (e) {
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
