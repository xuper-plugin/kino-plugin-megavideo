// The lists the tabs and rows are drawn from, besides sync's recentM / recentS / genres (README "Lists"). Pure: no `kino`.
//
// A BUCKET is the titles of one place on screen, kept as [okIds, restIds]: both newest first (highest id first), the
// `ok` titles (a server verified lately) apart from the others, each part cut to CAP. Rows take the ok part first and
// fill from the rest; storage stays small whatever the catalog grows to (a bucket is <= 2 * CAP ids).
//
//   m, s                  every movie / series
//   m/<genre>, s/<genre>  a genre of a kind (<genre>: a code of `g` that is not a category, see genres.js)
//   <cat>:m, <cat>:s      a category (code 1-5) of a kind
//   <cat>/<genre>         a genre inside a category (both kinds)

import { CATS, isCat, codesOf } from "../genres.js";
export { CATS, isCat, codesOf };
export const CAP = 150; // ids per part of a bucket

export const genresOf = codesOf;

/** The key of a kind's bucket for a code: a category's or a genre's. */
export const kindKey = (kind, code) => (isCat(Number(code)) ? `${code}:${kind}` : `${kind}/${code}`);

/** The buckets a title belongs to: its kind, each genre, each category and each category x genre. */
export function bucketKeys(kind, g) {
  const names = genresOf(g);
  const cats = names.filter(isCat);
  const gens = names.filter((n) => !isCat(n));
  const keys = [kind];
  for (const x of gens) keys.push(`${kind}/${x}`);
  for (const c of cats) {
    keys.push(`${c}:${kind}`);
    for (const x of gens) keys.push(`${c}/${x}`);
  }
  return keys;
}

const idNum = (a) => { const n = Number(a); return Number.isFinite(n) ? n : 0; };
/** Newest first: the highest id first (text order breaks a tie). */
export const newest = (a, b) => idNum(b) - idNum(a) || (a < b ? 1 : a > b ? -1 : 0);

/** Two buckets as one: each part newest first. */
export function merge(a, b) {
  const part = (i) => [...new Set([...(a ? a[i] : []), ...(b ? b[i] : [])])].sort(newest);
  return [part(0), part(1)];
}

/**
 * The ids a row shows: the ok ones first; with fewer than `minOk` of them, filled with the newest of the rest. `hidden`: ids
 * (a Set) never shown.
 * @param {[string[], string[]] | undefined} bucket
 */
export function pick(bucket, hidden, n, minOk) {
  const [o, r] = bucket || [[], []];
  const ok = hidden ? o.filter((i) => !hidden.has(i)) : o;
  if (ok.length >= minOk) return ok.slice(0, n);
  return [...ok, ...(hidden ? r.filter((i) => !hidden.has(i)) : r)].slice(0, n);
}

// ---- the curated Home rows (index.home) ----

export const HOME_ROWS = 8; // row codes 1-8 (names in plugin.js)
export const HOME_IDS = 40;
export const HOME_MAX_BYTES = 50000;

/** The rows of a curated-rows file, checked: [{ r: 1..8, ids: [<= 40 title ids] }], at most 50 KB; null when it is not one. */
export function cleanHome(doc) {
  if (!doc || doc.v !== 1 || !Array.isArray(doc.rows)) return null;
  const rows = [];
  for (const row of doc.rows) {
    const r = Number(row && row.r);
    if (!Number.isInteger(r) || r < 1 || r > HOME_ROWS || !Array.isArray(row.ids) || rows.some((x) => x.r === r)) continue;
    const ids = [...new Set(row.ids.map(String).filter((i) => /^[^:\s]{1,100}$/.test(i)))].slice(0, HOME_IDS);
    if (ids.length) rows.push({ r, ids });
  }
  while (rows.length && JSON.stringify(rows).length > HOME_MAX_BYTES) rows[rows.length - 1].ids.length > 1 ? rows[rows.length - 1].ids.pop() : rows.pop();
  return rows;
}

/** The logos of a curated-rows file: { title id: TMDB file_path } (at most LOGOS_MAX, a path like "/abc.png"); {} when it has none. */
export const LOGOS_MAX = 3000; // every title the TV can focus, not only Tendencias: its logo where the name goes
export function cleanLogos(doc) {
  const raw = doc && doc.logos && typeof doc.logos === "object" && !Array.isArray(doc.logos) ? doc.logos : {};
  const out = {};
  let n = 0; // counted here: asking the object for its keys each time took about 10 s on a slow TV
  for (const [id, path] of Object.entries(raw)) {
    if (n >= LOGOS_MAX) break;
    if (/^[^:\s]{1,100}$/.test(id) && typeof path === "string" && /^\/[A-Za-z0-9._-]{1,80}$/.test(path)) { out[id] = path; n++; }
  }
  return out;
}

// ---- facets (the Explorar screen): kind x year and kind x language, with the ok titles apart, as buckets of CAP_F ----
//
//   k:<kind>               every title of a kind (to filter by "only verified" alone)
//   y:<kind>:<decade>      2020s, 2010s, 2000s, 1990s, older
//   y:<kind>:<year>        one of the last YEARS_BACK years
//   l:<kind>:<letter>      a language with an active server: L latino, E castellano, S subtitulado

export const CAP_F = 600; // ids per part of a facet bucket
export const YEARS_BACK = 8;
export const LANGS = "LES";
export const DECADES = ["2020s", "2010s", "2000s", "1990s", "older"];

export const decadeOf = (n) => (n >= 2020 ? "2020s" : n >= 2010 ? "2010s" : n >= 2000 ? "2000s" : n >= 1990 ? "1990s" : "older");

/** The language letters of a title's `l`, in the fixed order "LES", without repeats; "" when none. */
export const langsOf = (l) => (typeof l === "string" ? [...LANGS].filter((c) => l.includes(c)).join("") : "");

/** The single years offered (this year and the YEARS_BACK - 1 before it), newest first. */
export const recentYears = (now = Date.now()) => { const y = new Date(now).getFullYear(); return Array.from({ length: YEARS_BACK }, (_, i) => y - i); };

/** The year of a title as a whole number, or 0 when it has none. */
export const yearNum = (y) => { const n = Math.trunc(Number(y)); return Number.isFinite(n) && n > 0 ? n : 0; };

export function facetKeys(kind, y, l, now = Date.now()) {
  const keys = [`k:${kind}`];
  const n = yearNum(y);
  if (n) {
    keys.push(`y:${kind}:${decadeOf(n)}`);
    if (recentYears(now).includes(n)) keys.push(`y:${kind}:${n}`);
  }
  for (const c of langsOf(l)) keys.push(`l:${kind}:${c}`);
  return keys;
}

// ---- the lists as sets (what sync keeps while it imports) and the plain values stored from them ----

export const GENRE_CAP = 2000; // ids per genre in `genres` (a value is at most 2 MB, and a title now has up to 5 genres)

export const emptyLists = () => ({ M: new Set(), S: new Set(), G: new Map(), B: new Map(), F: new Map() });

/** `ok`: the title has a server verified lately (its ids go in the ok part of each bucket). */
export function addTo(L, id, kind, g, ok, y, l, now = Date.now()) {
  (kind === "s" ? L.S : L.M).add(id);
  for (const code of genresOf(g)) {
    const name = String(code); // `genres` is keyed by the genre's code
    let s = L.G.get(name);
    if (!s) L.G.set(name, (s = new Set()));
    s.add(id);
  }
  for (const key of bucketKeys(kind === "s" ? "s" : "m", g)) {
    let b = L.B.get(key);
    if (!b) L.B.set(key, (b = { o: new Set(), r: new Set() }));
    (ok ? b.o : b.r).add(id);
  }
  for (const key of facetKeys(kind === "s" ? "s" : "m", y, l, now)) {
    let b = L.F.get(key);
    if (!b) L.F.set(key, (b = { o: new Set(), r: new Set() }));
    (ok ? b.o : b.r).add(id);
  }
}

/** How many titles each category tab has. */
function catsOf(m, s, buckets) {
  const cats = { m, s };
  for (const [key, b] of Object.entries(buckets)) {
    const c = /^([^:/]+):[ms]$/.exec(key);
    if (c && isCat(Number(c[1]))) cats[c[1]] = (cats[c[1]] || 0) + b[0].length + b[1].length;
  }
  return cats;
}

/** The 40 genres (not categories) with the most titles, from [code, how many]. */
const topGenres = (sizes) => sizes.filter(([n]) => !isCat(Number(n))).sort((a, c) => c[1] - a[1] || Number(a[0]) - Number(c[0])).slice(0, 40).map(([n]) => Number(n));

/** The plain values of the lists, each cut to its cap. */
export function listValues(L) {
  const two = (map, cap) => {
    const out = {};
    for (const key of [...map.keys()].sort()) { const v = map.get(key); out[key] = [v.o, v.r].map((ids) => [...ids].sort(newest).slice(0, cap)); }
    return out;
  };
  const g = {};
  for (const name of [...L.G.keys()].sort()) g[name] = [...L.G.get(name)].sort(newest).slice(0, GENRE_CAP);
  const buckets = two(L.B, CAP);
  return { recentM: [...L.M].sort(newest), recentS: [...L.S].sort(newest), genres: g, buckets, cats: catsOf(L.M.size, L.S.size, buckets), facets: two(L.F, CAP_F),
    gnames: topGenres([...L.G].map(([n, ids]) => [n, ids.size])), titles: L.M.size + L.S.size };
}

/** `ids` (newest first) without the `gone` ones (a Map or Set) and with the `add` ones in their place. */
function updated(ids, gone, add) {
  const out = (Array.isArray(ids) ? ids : []).map(String).filter((id) => !gone.has(id));
  for (const id of add || []) {
    let a = 0, b = out.length; // its place, by halves
    while (a < b) { const m = (a + b) >> 1; if (newest(out[m], id) <= 0) a = m + 1; else b = m; }
    out.splice(a, 0, id);
  }
  return out;
}

/**
 * The stored values `v` (listValues' shape) with a chunk's summary applied: `[i, k, g, ok, y, l]` per title, or `[i]` when it left. Each
 * list is walked once and never sorted: taking each title out of every list and sorting them all again was 5-9 s per chunk in Kino's
 * engine on a PC, and over Kino's 20 s on a TV, where the chunk was then cut and started again for ever.
 */
export function applyRows(v, rows, now = Date.now()) {
  const last = new Map(); // a title named twice: its last row
  for (const t of rows) if (Array.isArray(t)) last.set(String(t[0]), t);
  const A = emptyLists(); // what comes in
  for (const [id, t] of last) if (t.length > 1) addTo(A, id, t[1] === "s" ? "s" : "m", t[2], t[3], t[4], t[5], now);
  const keys = (o, map) => [...new Set([...Object.keys(o || {}), ...map.keys()])].sort();
  const two = (o, map, cap) => {
    const out = {};
    for (const key of keys(o, map)) {
      const had = (o && o[key]) || [], add = map.get(key) || { o: null, r: null };
      const ok = updated(had[0], last, add.o), rest = updated(had[1], last, add.r);
      if (ok.length || rest.length) out[key] = [ok.slice(0, cap), rest.slice(0, cap)];
    }
    return out;
  };
  const genres = {}, sizes = [];
  for (const name of keys(v.genres, A.G)) {
    const ids = updated(v.genres && v.genres[name], last, A.G.get(name));
    if (!ids.length) continue;
    genres[name] = ids.slice(0, GENRE_CAP);
    sizes.push([name, ids.length]);
  }
  const recentM = updated(v.recentM, last, A.M), recentS = updated(v.recentS, last, A.S), buckets = two(v.buckets, A.B, CAP);
  return { recentM, recentS, genres, buckets, cats: catsOf(recentM.length, recentS.length, buckets), facets: two(v.facets, A.F, CAP_F),
    gnames: topGenres(sizes), titles: recentM.length + recentS.length };
}

/** The lists of rows `[i, k, g, ok, y, l]`, as `listValues` gives them. */
export function buildLists(rows, now = Date.now()) {
  const L = emptyLists();
  for (const [i, k, g, ok, y, l] of rows) addTo(L, String(i), k === "s" ? "s" : "m", g, ok, y, l, now);
  return listValues(L);
}
