// @ts-check
/// <reference path="../kino.d.ts" />
// MegaVideo: a Kino plugin whose catalog lives in this repository's "catalog" release (index.json, the base parts and the
// chunks of changes; the format is in README.md). The catalog is kept in kino.catalog by src/catalog/sync.js.
//
// Refs:  m:<id>  a movie        s:<id>  a series        e:<id>:<season>:<episode>  one episode
//        c:m:<id>:<h>  or  c:e:<id>:<season>:<episode>:<h>   one copy (h = a short hash of its URL) as an alternative
//        browse:recent | browse:recentTv | browse:genre:<name> | browse:genre:m:<name> | browse:genre:s:<name> (a tab's)
// Docs: https://kinotvapp.github.io/kino-plugins/

import { ensureFresh, step, status, markRefreshDue } from "./catalog/sync.js";
import { makeStandardScreen } from "./std/index.js";
import { supportNode, RESOLVER_REPO } from "./std/view.js";
import { LOGO, LOGO_ASPECT } from "./logo.js";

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
    gateIntro: "Películas y series de muchas fuentes en un solo catálogo.",
    preparing: (pct) => `Preparando el catálogo… ${pct} %`,
    preparingStart: "Preparando el catálogo…",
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
    gateIntro: "Movies and series from many sources in a single catalog.",
    preparing: (pct) => `Preparing the catalog… ${pct} %`,
    preparingStart: "Preparing the catalog…",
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
const HOME_RECENT = 12;
const HOME_GENRE_ITEMS = 12;
const HOME_GENRES = 8;
const MIN_GENRE = 3; // a genre row needs at least this many titles
const GET_BATCH = 500; // kino.catalog.get's most ids per call
const SEARCH_PAGE = 100;
const SEARCH_PAGES = 3;
const MAX_TRIES = 6; // copies tried per play
const TRY_BUDGET_MS = 10000; // resolve has 20 s: an attempt that starts just under this can take 10 s more, so no new copy is tried after it
const REFRESH_BEFORE_MS = 13000; // resolve reads the index again only this early (with REFRESH_INDEX_MS at most); later it marks it due
const REFRESH_INDEX_MS = 4000;
const GENRE_SCAN = 60; // genre ids read at a time when a tab's "Ver todo" keeps one kind
const GENRE_SCANS = 10; // reads at most per page (a page may come short; its cursor goes on)

function stored(name, fallback) {
  try { const v = kino.storage.get(name); return v ? JSON.parse(v) : fallback; } catch { return fallback; }
}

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
const genresOf = (m) => (typeof m.g === "string" ? m.g.split(",").map((s) => s.trim()).filter(Boolean).slice(0, 5) : []);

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

// ---- home / browse / search ----

export async function home() {
  const recentM = stored("recentM", []);
  const recentS = stored("recentS", []);
  const genres = stored("genres", {});
  if (!recentM.length && !recentS.length) return [];
  const rows = [];
  const add = (row) => { if (row.items.length) rows.push(row); };
  add({ id: "recent", title: t("recent"), ref: "browse:recent", items: await cards(recentM.slice(0, HOME_RECENT)), genre: /** @type {"peliculas"} */ ("peliculas") });
  add({ id: "recentTv", title: t("recentTv"), ref: "browse:recentTv", items: await cards(recentS.slice(0, HOME_RECENT)), genre: /** @type {"series"} */ ("series") });
  const names = Object.keys(genres)
    .filter((n) => Array.isArray(genres[n]) && genres[n].length >= MIN_GENRE)
    .sort((a, b) => genres[b].length - genres[a].length || (a < b ? -1 : 1))
    .slice(0, HOME_GENRES);
  for (const name of names) {
    add({ id: "genre:" + name, title: name, ref: "browse:genre:" + encodeURIComponent(name), items: await cards(genres[name].slice(0, HOME_GENRE_ITEMS)) });
  }
  return rows;
}

export async function section() {
  const rows = await home();
  const first = rows[0] && rows[0].items.find((i) => i.backdrop);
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

export async function browse(ref, cursor) {
  const parts = String(ref).split(":");
  let list, kind = "";
  if (parts[1] === "recent") list = stored("recentM", []);
  else if (parts[1] === "recentTv") list = stored("recentS", []);
  else if (parts[1] === "genre" && parts.length >= 3) {
    // browse:genre:<name> (Kino's home: both kinds) or browse:genre:m|s:<name> (a tab's row: that kind only)
    if (parts.length >= 4 && (parts[2] === "m" || parts[2] === "s")) kind = parts[2];
    const raw = parts.slice(kind ? 3 : 2).join(":");
    let name;
    try { name = decodeURIComponent(raw); } catch { name = raw; }
    const g = stored("genres", {});
    list = Object.prototype.hasOwnProperty.call(g, name) && Array.isArray(g[name]) ? g[name] : [];
  } else throw kino.error("not_found", "unknown browse ref: " + ref, { userMessage: t("notFound") });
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

/** One copy through the shared resolver, the catalog's URL and referer exactly as stored. */
async function play(sv) {
  let res;
  try { res = await kino.plugins.call("resolver", "resolve", { url: sv[0], referer: sv[4] || null }); }
  catch (e) {
    if (e && e.code === "provider_missing") throw resolverMissingError();
    throw kino.error("unavailable", "resolver " + ((e && e.code) || "call failed"));
  }
  const s = (res && Array.isArray(res.streams) ? res.streams : []).find((x) => x && x.url);
  if (!s) throw kino.error("unavailable", "no stream" + (res && res.error ? ": " + res.error : ""));
  const headers = {};
  if (s.referer) headers.Referer = s.referer;
  if (Array.isArray(s.headers)) { for (const h of s.headers) if (h && h.name) headers[h.name] = String(h.value); }
  else if (s.headers && typeof s.headers === "object") Object.assign(headers, s.headers);
  return { url: s.url, mime: s.kind === "hls" ? "application/x-mpegURL" : "video/mp4", headers, expiresInSeconds: 3600 };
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
async function noCopy(s, t0) {
  let read = false;
  if (Date.now() - t0 < REFRESH_BEFORE_MS) {
    try { read = await ensureFresh({ force: true, timeoutMs: REFRESH_INDEX_MS }); } catch { /* offline: marked due below */ }
  }
  if (!read) { try { markRefreshDue(); } catch { /* storage refused: the 6 h refresh still comes */ } }
  return kino.error("not_found", "no copy loaded for " + s, { userMessage: t("noStreams") });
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
    try { return await play(sv); } catch (e) {
      if (missing(e)) throw e;
      throw kino.error("unavailable", "copy failed", { userMessage: t("noStreams") });
    }
  }
  const list = ranked(all);
  const started = Date.now();
  const failed = new Set();
  for (let i = 0; i < Math.min(list.length, MAX_TRIES) && Date.now() - started < TRY_BUDGET_MS; i++) {
    let stream;
    try { stream = await play(list[i]); } catch (e) { if (missing(e)) throw e; failed.add(list[i]); continue; }
    // the copies that failed here go last, so Kino does not try known-dead ones first
    const rest = list.filter((_, j) => j !== i);
    const order = [...rest.filter((sv) => !failed.has(sv)), ...rest.filter((sv) => failed.has(sv))];
    return { ...stream, alternatives: order.map((sv) => ({ label: label(sv), ref: copyRef(p, sv) })) };
  }
  throw await noCopy(s, t0);
}

// ---- screen: the resolver gate (std), the catalog gate and the tabs ----

const CATCHUP_MS = 2500; // the screen's timer while the catalog catches up with the changes
const CATCHUP_BUDGET_MS = 3000; // a catch-up step's own budget: the person's taps wait behind it on the screen's worker
const VIEW_GENRE_SCAN = 120; // titles of a genre read to fill a tab's row of that kind

/** A tab's rows (movies or series) from the local catalog: the newest, then a row per genre. Runs from screenEvent only. */
async function loadRows(tab) {
  const tv = tab === "series";
  const kind = tv ? "s" : "m";
  const rows = [];
  const add = (id, title, titleEn, ref, items) => { if (items.length) rows.push({ id, title, titleEn, ref, items }); };
  const recent = stored(tv ? "recentS" : "recentM", []);
  add(tv ? "recentTv" : "recent", tv ? T.es.recentTv : T.es.recent, tv ? T.en.recentTv : T.en.recent, tv ? "browse:recentTv" : "browse:recent", await cards(recent.slice(0, HOME_RECENT)));
  const genres = stored("genres", {});
  const names = Object.keys(genres)
    .filter((n) => Array.isArray(genres[n]) && genres[n].length >= MIN_GENRE)
    .sort((a, b) => genres[b].length - genres[a].length || (a < b ? -1 : 1))
    .slice(0, HOME_GENRES);
  for (const name of names) {
    const items = (await titles(genres[name].slice(0, VIEW_GENRE_SCAN))).filter((m) => m.k === kind).slice(0, HOME_GENRE_ITEMS).map(card);
    add("genre:" + name, name, name, `browse:genre:${kind}:${encodeURIComponent(name)}`, items);
  }
  return rows;
}

let std = null;
const standard = () => (std ??= makeStandardScreen({
  kino, name: "MegaVideo", logo: LOGO, logoAspect: LOGO_ASPECT, needsResolver: true, hasSettings: true,
  tabs: [
    { id: "movies", label: T.es.tabMovies, labelEn: T.en.tabMovies },
    { id: "series", label: T.es.tabSeries, labelEn: T.en.tabSeries },
  ],
  loadTab: async (tab) => ({ rows: await loadRows(tab === "series" ? "series" : "movies") }),
}));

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
  const tree = await standard().screen(c);
  // A usable catalog with changes still to apply: the rows are on show and a timer applies them, one step at a time.
  if (state.catchUp && c.installed && c.installed[RESOLVER_REPO] && !settings && tree && typeof tree === "object") {
    const own = { ms: CATCHUP_MS, event: "catchUp" };
    const std = tree.every ? (Array.isArray(tree.every) ? tree.every : [tree.every]) : [];
    return { ...tree, every: [...std, own] };
  }
  return tree;
}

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
        if (!status().ready) return { state: { ready: true, syncing: true, syncFailed: false, progress: progressNow() } };
        // A catalog the person can already use: its rows at once, all local; the catchUp timer reads the index and takes in changes.
        return ready(ev, { syncing: false, catchUp: true });
      }
      case "catchUp": {
        // Only a catalog that went away (a new base cleared it) sends the person back to the gate.
        const gate = (label) => ({ state: { syncing: true, syncFailed: false, catchUp: false, progress: progressNow(), ...(label ? { label } : {}) } });
        if (!status().ready) return gate();
        try {
          let tried = false; // one index read per tick at most: ensureFresh reads it when stale or owed, then step does not
          try { await ensureFresh(); tried = true; } catch (e) { try { kino.log("refresh failed: " + ((e && (e.code || e.message)) || e)); } catch { /* no log */ } }
          const seq = kino.storage.get("seq");
          const r = await step({ budgetMs: CATCHUP_BUDGET_MS, indexTried: tried });
          if (!status().ready) return gate(r.label); // the step started a new base: the gate's ticks finish it
          if (!r.done) return { state: { catchUp: true } };
          if (kino.storage.get("seq") === seq) return { state: { catchUp: false } };
          // changes were applied: the loaded rows are read again, so the new titles show without reopening
          const o = await standard().screenEvent({ ...ev, name: "retry" });
          return { state: { catchUp: false, ...((o && o.state) || {}) } };
        } catch (e) {
          try { kino.log("catchUp failed: " + ((e && (e.code || e.message)) || e)); } catch { /* no log */ }
          return { state: { catchUp: false } };
        }
      }
      case "download": // Retry: a new timer name, so a timer Kino switched off ticks again
        return { state: { syncing: true, syncFailed: false, noSpace: false, syncGen: int(ev && ev.state && ev.state.syncGen) + 1 } };
      case "syncTick": {
        let r;
        try { r = await step(); } catch (e) {
          try { kino.log("syncTick failed: " + ((e && (e.code || e.message)) || e)); } catch { /* no log */ }
          const noSpace = !!(e && e.code === "no_space");
          const toast = noSpace ? { text: T.es.noSpace, textEn: T.en.noSpace, role: "error" } : { text: T.es.prepareFailed, textEn: T.en.prepareFailed, role: "error" };
          return { state: { syncing: false, syncFailed: true, noSpace }, toast };
        }
        // The gate ends once the base is in (the catalog is usable); the changes still pending go on behind the rows.
        if (!r.done && !status().ready) return { state: { syncing: true, progress: r.progress, label: r.label } };
        return ready(ev, { syncing: false, syncFailed: false, progress: 1, catchUp: !r.done });
      }
      case "close_screen":
        return { close: true };
      default:
        return (await standard().screenEvent(ev)) || {};
    }
  } catch (e) {
    try { kino.log("screenEvent " + name + " failed: " + ((e && (e.code || e.message)) || e)); } catch { /* no log */ }
    // A failed `open` shows the tab as failed, so its Retry banner is there (no timer would ever load it otherwise).
    if (name === "open" || name === "syncTick") {
      const tab = ev && ev.state && (ev.state.tab === "series" || ev.state.tab === "movies") ? ev.state.tab : "movies";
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
  if (s.ready) return { ready: true };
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
  // Done once the base is in (setupStatus is ready then); the changes after it are taken in behind the screen's rows.
  return r.done || status().ready ? { done: true, progress: 1 } : { done: false, progress: r.progress, label: r.label };
}

// ---- settings status ----

export async function settingsStatus(key) {
  await null;
  if (key !== "indexStatus") return { text: "?", textEn: "?" };
  const m = stored("recentM", []).length;
  const s = stored("recentS", []).length;
  return { text: T.es.status(m, s), textEn: T.en.status(m, s) };
}
