// The lists the tabs and rows are drawn from, besides sync's recentM / recentS / genres (README "Lists"). Pure: no `kino`.
//
// A BUCKET is the titles of one place on screen, kept as [okIds, restIds]: both newest first (highest id first), the
// `ok` titles (a server verified lately) apart from the others, each part cut to CAP. Rows take the ok part first and
// fill from the rest; storage stays small whatever the catalog grows to (a bucket is <= 2 * CAP ids).
//
//   m, s                  every movie / series
//   m/<genre>, s/<genre>  a genre of a kind (the genre is any name of `g` that is not a category)
//   <Cat>:m, <Cat>:s      a category of a kind (Anime, Dorama, Documental, Animados, Donghua)
//   <Cat>/<genre>         a genre inside a category (both kinds)

/** The categories of origin, as `g` names them first (a title's `g`: "Anime, Acción, Aventura"). */
export const CATS = ["Anime", "Dorama", "Documental", "Animados", "Donghua"];
export const CAP = 150; // ids per part of a bucket

export const genresOf = (g) => (typeof g === "string" ? g.split(",").map((s) => s.trim()).filter(Boolean) : []);

/** The key of a kind's bucket for a name: a category's or a genre's. */
export const kindKey = (kind, name) => (CATS.includes(name) ? `${name}:${kind}` : `${kind}/${name}`);

/** The buckets a title belongs to: its kind, each genre, each category and each category x genre. */
export function bucketKeys(kind, g) {
  const names = [...new Set(genresOf(g))];
  const cats = names.filter((n) => CATS.includes(n));
  const gens = names.filter((n) => !CATS.includes(n));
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
