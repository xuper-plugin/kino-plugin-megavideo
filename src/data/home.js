// What the Cine home draws, read from the local catalog: the rows (history, curated, newest, categories), the newest titles with a
// backdrop (the hero's fallback) and each lead title's first genre. The screen is a pure view, so the data is loaded by an event
// (loadHome), kept in memory and as a copy in kino.storage, and read back synchronously (readHome).
import { fetchRelease } from "../catalog/release.js";
import { CATS, merge, langsOf } from "../catalog/lists.js";
import { status } from "../catalog/sync.js";
import { carteleraItem } from "./cartelera.js";
import { makeMetaCache } from "../std/metaCache.js";
import { isCat, nameOf, codesOf } from "../genres.js";
import {
  stored, hiddenSet, bucketOf, recentBucket, seenList, seenSpec, curatedSpecs, rowIds, slideIds, dress, latestBadge, SEEN_MAX,
  genreNames, genreSpec, isEs,
} from "./rows.js";

const KEY = "ui1:home";
const MAX_AGE_MS = 10 * 60 * 1000; // a copy older than this is read again (the one on show stays until the new one is in)
/** The kept copy's size limit: a value of storageLarge is at most 2 MiB (a text of accents is up to two bytes a character). */
export const limits = { maxChars: 900000 };
const CURATED = new Set(["home.1", "home.2", "home.3", "home.4", "home.5"]); // Tendencias (hero + Top 10), its movies / series versions (the sections' own), Nuevos capítulos, Estrenos
const SECTION_GENRES = 6; // genre rows of a section
const MIN_KIND_GENRE = 2; // titles a genre needs for a row in Películas / Series

/** @typedef {{ id: string, title: string, titleEn?: string, ref?: string, items: any[] }} HomeRow */
/** The Home famili generates from the whole catalog (scripts/gen-home.mjs, every 3 h, gzipped JSON): what a phone with no catalog yet paints at once. */
export const PRE_URL = "https://github.com/xuper-plugin/kino-plugin-megavideo/releases/download/catalog/home-screen.json.gz";
const PRE_TIMEOUT_MS = 8000;

/** @typedef {{ at: number, seenAt: number, hidden: number, cat?: string, cur?: string, ln?: string, partial?: boolean, pre?: boolean, rows: HomeRow[], fresh: any[], genre: Record<string, number>, lang?: Record<string, string>, logo?: Record<string, string> }} HomeData */

let memo = /** @type {HomeData | null} */ (null);

/** The catalog the data was read from: its sequence, its title count, its schema and base (a sync or an import moves them, and the rows with them; an import over a catalog moves `schema` or `baseId` only when it ends). */
const catKey = () => JSON.stringify([kino.storage.get("seq"), kino.storage.get("titles"), kino.storage.get("schema"), kino.storage.get("baseId")]);
/** The curated rows file the data was read with (its sha, else its date): a new one moves the Top 10, the hero and the rows. */
const curKey = () => { const h = stored("home", null); return h && typeof h === "object" ? String(h.sha || h.at || (Array.isArray(h.rows) ? h.rows.length : "")) + ":" + (h.logos ? Object.keys(h.logos).length : "-") : ""; };
/** The language the badges ("T2 · E5" / "S2 · E5") were written in: a change of the app's language reads the data again. */
const lnKey = () => (isEs() ? "es" : "en");
const seenAt = () => { const l = seenList(); return l.length ? Number(l[0].at) || 0 : 0; };

/** The home data in memory, else the kept copy, else null. Synchronous: the screen calls it. */
export function readHome() {
  if (memo) return memo;
  const d = stored(KEY, null);
  if (d && Array.isArray(d.rows) && Array.isArray(d.fresh)) memo = d;
  return memo;
}

/** The card of famili's Home (kept data: rows and fresh) or of La cartelera with this ref, or null; only our own refs (m:<id> / s:<id>). */
export function preItem(ref) {
  if (!/^[ms]:[^:]+$/.test(String(ref || ""))) return null;
  const d = readHome();
  return (d && [...d.rows.flatMap((r) => r.items || []), ...d.fresh].find((c) => c && c.ref === ref)) || carteleraItem(ref);
}

/**
 * The home data has to be read again: none yet, a copy too old, a trimmed one (it kept less than it read: after a restart only the
 * copy is there), or the history, the hidden titles, the catalog, the curated rows or the language changed since.
 */
export function homeStale() {
  const d = readHome();
  // nothing to read it from yet: famili's Home (`pre`) stays until the whole catalog is in, a home of our own until part 1 is
  if (d) { const s = status(); if (d.pre ? !s.ready : !s.usable) return false; }
  return !d || Date.now() - Number(d.at) > MAX_AGE_MS || d.seenAt !== seenAt() || d.hidden !== hiddenSet().size || d.cat !== catKey() || (d.cur || "") !== curKey()
    || d.partial === true || (d.ln || "") !== lnKey();
}

/** The first genre (not a category) of a title record, or 0. */
const genreOf = (m) => codesOf(m.g).find((c) => !isCat(c)) || 0;

/** Reads the rows of the Cine home from the catalog, keeps them and returns them. */
export async function loadHome() {
  const B = stored("buckets", {});
  const hidden = hiddenSet();
  const M = recentBucket(B, "m"), S = recentBucket(B, "s");
  const specs = [
    seenSpec(hidden, "", null),
    // the sections (src/ui/section.js): the whole history for Seguir viendo, and a category's movies and series (the home leaves them out)
    { ...seenSpec(hidden, "", null), id: "sec.seen", max: SEEN_MAX },
    ...curatedSpecs(hidden, null).filter((s) => CURATED.has(s.id)).map((s) => (s.id === "home.4" ? { ...s, badge: latestBadge } : s)),
    { id: "recent", title: "Películas recién agregadas", titleEn: "Recently added movies", ref: "browse:recent", ids: rowIds(M, hidden) },
    { id: "recentTv", title: "Series recién agregadas", titleEn: "Recently added series", ref: "browse:recentTv", ids: rowIds(S, hidden) },
    ...CATS.map((c) => ({ id: "cat." + c, title: nameOf(c, true), titleEn: nameOf(c, false), ref: "browse:g:a:" + c,
      ids: rowIds(merge(bucketOf(B, c + ":m"), bucketOf(B, c + ":s")), hidden) })),
    ...CATS.flatMap((c) => [["m", "películas", "movies"], ["s", "series", "series"]].map(([k, es, en]) => ({ id: "sec." + c + "." + k,
      title: nameOf(c, true) + ": " + es, titleEn: nameOf(c, false) + ": " + en, ref: "browse:g:" + k + ":" + c, ids: rowIds(bucketOf(B, c + ":" + k), hidden) }))),
    // a category's own history (Donghua's too inside Anime), and the genre rows of each section, the most populated first
    ...CATS.map((c) => ({ ...seenSpec(hidden, "", c === 1 ? [1, 5] : [c]), id: "sec." + c + ".seen" })),
    ...["m", "s"].flatMap((k) => genreNames(B, k + "/", MIN_KIND_GENRE).slice(0, SECTION_GENRES)
      .map((code) => ({ ...genreSpec(code, `browse:g:${k}:${code}`, rowIds(bucketOf(B, `${k}/${code}`), hidden)), id: `sec.${k}.genre.${code}` }))),
    ...CATS.flatMap((c) => genreNames(B, c + "/").slice(0, SECTION_GENRES)
      .map((code) => ({ ...genreSpec(code, `browse:g:c${c}:${code}`, rowIds(bucketOf(B, `${c}/${code}`), hidden)), id: `sec.${c}.genre.${code}` }))),
  ];
  // the newest of both kinds, alternating, for a hero when the curated rows say nothing
  const a = slideIds(M, hidden), b = slideIds(S, hidden);
  const candidates = [];
  for (let i = 0; i < Math.max(a.length, b.length); i++) { if (i < a.length) candidates.push(a[i]); if (i < b.length) candidates.push(b[i]); }
  const { rows, slides, byId } = await dress(specs, candidates);
  // by card id: the first genre and the languages (letters of `l`)
  const genre = {}, lang = {};
  const lead = [...rows.flatMap((r) => r.items), ...slides];
  for (const c of lead) {
    const m = byId.get(c.ref.slice(2));
    if (!m) continue;
    const g = genreOf(m);
    if (g) genre[c.id] = g;
    const l = langsOf(m.l);
    if (l) lang[c.id] = l;
  }
  // the logo pictures of the titles the hero can show (Tendencias rows and the newest): from the curated file, none when it has none
  const paths = (stored("home", null) || {}).logos || {};
  const logo = {};
  for (const c of [...rows.flatMap((r) => r.items), ...slides]) { // every title the home shows: the TV draws its logo on focus
    const p = paths[c.ref.slice(2)];
    if (typeof p === "string") logo[c.id] = "https://image.tmdb.org/t/p/w500" + p;
  }
  // a title with no curated logo gets the one TMDB gave when it was asked (learnLogos), if any
  const meta = logoMeta();
  for (const c of [...rows.flatMap((r) => r.items), ...slides]) {
    if (logo[c.id]) continue;
    const l = meta.known(c.id).logo;
    if (l) logo[c.id] = l;
  }
  /** @type {HomeData} */
  const data = { at: Date.now(), seenAt: seenAt(), hidden: hidden.size, cat: catKey(), cur: curKey(), ln: lnKey(), rows, fresh: slides, genre, lang, logo };
  keep(data);
  return data;
}

const LOGO_KEY = "homeMeta"; // its own book: the ids here are this plugin's card ids
const LOGO_TICK_CARDS = 6; // titles asked of TMDB per tick (the screen's events wait behind it)
const LOGO_TICK_MS = 3000;
const logoMeta = () => makeMetaCache({ kino, key: LOGO_KEY });
/** The titles still to ask for a logo: "Seguir viendo" first, then the first row and the slides; none the curated file or TMDB answered. */
function logosOwed(d, meta) {
  const seen = d.rows.find((r) => r.id === "seen"), first = d.rows[0];
  const cards = [...(seen ? seen.items : []), ...(first && first !== seen ? first.items : []), ...d.fresh];
  return cards.filter((c) => c && !(d.logo && d.logo[c.id]) && !meta.asked(c.id));
}
/** Whether a tick of learnLogos has something to ask (and Kino can answer): the screen keeps its timer on while so. Not while the catalog comes in: it would wait behind TMDB. */
export function logosWanted() {
  if (!status().ready || status().importing) return false;
  try { const d = readHome(), meta = logoMeta(); return !!d && meta.usable() && logosOwed(d, meta).length > 0; } catch { return false; }
}
/**
 * Asks TMDB (kino.meta, from a tick of the screen: a call the person started) for the logos of a few titles that have none, keeps
 * what it learns and puts it in the home data. Never throws. Returns whether another tick is worth it.
 */
export async function learnLogos() {
  try {
    const d = readHome(), meta = logoMeta();
    if (!d || !meta.usable()) return false;
    const todo = logosOwed(d, meta).slice(0, LOGO_TICK_CARDS);
    if (!todo.length || (await meta.fill(todo, LOGO_TICK_MS)) === 0) return false; // nothing answered: not asked again until the next opening
    d.logo = d.logo || {};
    for (const c of todo) { const l = meta.known(c.id).logo; if (l) d.logo[c.id] = l; }
    keep(d);
    return logosOwed(d, meta).length > 0;
  } catch { return false; }
}

/**
 * famili's Home, when there is no home data yet (a new install, or a catalog that went away): kept as the home data, marked `pre`,
 * so the screen draws it while the catalog imports behind it. True when there is home data to draw (this one or the one there was).
 */
export async function fetchPreHome() {
  if (readHome()) return true;
  try {
    const r = await fetchRelease(PRE_URL, { timeoutMs: PRE_TIMEOUT_MS });
    if (!r.ok) return false;
    const d = JSON.parse(kino.crypto.gunzip(r.base64()));
    if (!d || !Array.isArray(d.rows) || !Array.isArray(d.fresh) || !d.rows.length) return false;
    keep({ ...d, at: Date.now(), pre: true });
    return true;
  } catch { return false; }
}

/** [data] in memory and as the kept copy. */
function keep(data) {
  memo = data;
  try {
    let text = JSON.stringify(data);
    // Over the limit: the copy keeps less (the sections' rows go first, then all but six rows), says so (`partial`, so a restart reads
    // the data again) and keeps the genre and language of the cards it still has only.
    if (text.length > limits.maxChars) text = JSON.stringify(trimmed(data, data.rows.filter((r) => !/^sec[.]/.test(r.id))));
    if (text.length > limits.maxChars) text = JSON.stringify(trimmed(data, data.rows.filter((r) => !/^sec[.]/.test(r.id)).slice(0, 6)));
    if (text.length <= limits.maxChars) kino.storage.set(KEY, text);
  } catch { /* no storage: the copy in memory is all there is */ }
}

/** [data] with only [rows], marked `partial`, its genre and language maps cut to the cards that are left. */
function trimmed(data, rows) {
  const ids = new Set([...rows.flatMap((r) => r.items), ...data.fresh].map((c) => c.id));
  const keep = (m) => Object.fromEntries(Object.entries(m || {}).filter(([id]) => ids.has(id)));
  return { ...data, rows, partial: true, genre: keep(data.genre), lang: keep(data.lang) };
}

/** Forgets what is in memory (tests start from a clean sandbox). */
export function resetHome() { memo = null; }
