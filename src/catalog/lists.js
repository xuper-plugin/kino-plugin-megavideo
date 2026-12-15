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
  for (const [id, path] of Object.entries(raw)) {
    if (Object.keys(out).length >= LOGOS_MAX) break;
    if (/^[^:\s]{1,100}$/.test(id) && typeof path === "string" && /^\/[A-Za-z0-9._-]{1,80}$/.test(path)) out[id] = path;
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
