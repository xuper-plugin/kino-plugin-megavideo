// What the Cine home draws, read from the local catalog: the rows (history, curated, newest, categories), the newest titles with a
// backdrop (the hero's fallback) and each lead title's first genre. The screen is a pure view, so the data is loaded by an event
// (loadHome), kept in memory and as a copy in kino.storage, and read back synchronously (readHome).
import { CATS, merge, langsOf } from "../catalog/lists.js";
import { isCat, nameOf, codesOf } from "../genres.js";
import {
  stored, hiddenSet, bucketOf, recentBucket, seenList, seenSpec, curatedSpecs, rowIds, slideIds, dress, latestBadge, SEEN_MAX,
} from "./rows.js";

const KEY = "ui1:home";
const MAX_AGE_MS = 10 * 60 * 1000; // a copy older than this is read again (the one on show stays until the new one is in)
const MAX_CHARS = 100000;
const CURATED = new Set(["home.1", "home.4", "home.5"]); // Tendencias (hero + Top 10), Nuevos capítulos, Estrenos

/** @typedef {{ id: string, title: string, titleEn?: string, ref?: string, items: any[] }} HomeRow */
/** @typedef {{ at: number, seenAt: number, hidden: number, cat?: string, cur?: string, rows: HomeRow[], fresh: any[], genre: Record<string, number>, lang?: Record<string, string>, resume?: Record<string, [number, number]> }} HomeData */

let memo = /** @type {HomeData | null} */ (null);

/** The catalog the data was read from: its sequence and its title count (a sync or an import moves either, and the rows with them). */
const catKey = () => JSON.stringify([kino.storage.get("seq"), kino.storage.get("titles")]);
/** The curated rows file the data was read with (its sha, else its date): a new one moves the Top 10, the hero and the rows. */
const curKey = () => { const h = stored("home", null); return h && typeof h === "object" ? String(h.sha || h.at || (Array.isArray(h.rows) ? h.rows.length : "")) : ""; };
const seenAt = () => { const l = seenList(); return l.length ? Number(l[0].at) || 0 : 0; };

/** The home data in memory, else the kept copy, else null. Synchronous: the screen calls it. */
export function readHome() {
  if (memo) return memo;
  const d = stored(KEY, null);
  if (d && Array.isArray(d.rows) && Array.isArray(d.fresh)) memo = d;
  return memo;
}

/** The home data has to be read again: none yet, a copy too old, or the history or the hidden titles changed since. */
export function homeStale() {
  const d = readHome();
  return !d || Date.now() - Number(d.at) > MAX_AGE_MS || d.seenAt !== seenAt() || d.hidden !== hiddenSet().size || d.cat !== catKey() || (d.cur || "") !== curKey();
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
  ];
  // the newest of both kinds, alternating, for a hero when the curated rows say nothing
  const a = slideIds(M, hidden), b = slideIds(S, hidden);
  const candidates = [];
  for (let i = 0; i < Math.max(a.length, b.length); i++) { if (i < a.length) candidates.push(a[i]); if (i < b.length) candidates.push(b[i]); }
  const { rows, slides, byId } = await dress(specs, candidates);
  // by card id: the first genre, the languages (letters of `l`) and, for a series in the history, the episode to go on from
  const genre = {}, lang = {}, resume = {};
  const lead = [...rows.flatMap((r) => r.items), ...slides];
  for (const c of lead) {
    const m = byId.get(c.ref.slice(2));
    if (!m) continue;
    const g = genreOf(m);
    if (g) genre[c.id] = g;
    const l = langsOf(m.l);
    if (l) lang[c.id] = l;
  }
  for (const x of seenList()) if (x.kind === "s" && Number.isFinite(x.s) && Number.isFinite(x.e)) resume["s" + x.id] = [x.s, x.e];
  /** @type {HomeData} */
  const data = { at: Date.now(), seenAt: seenAt(), hidden: hidden.size, cat: catKey(), cur: curKey(), rows, fresh: slides, genre, lang, resume };
  memo = data;
  try {
    let text = JSON.stringify(data);
    if (text.length > MAX_CHARS) text = JSON.stringify({ ...data, rows: data.rows.filter((r) => !/^sec./.test(r.id)) }); // the sections reload
    if (text.length > MAX_CHARS) text = JSON.stringify({ ...data, rows: data.rows.filter((r) => !/^sec./.test(r.id)).slice(0, 6) });
    if (text.length <= MAX_CHARS) kino.storage.set(KEY, text);
  } catch { /* no storage: the copy in memory is all there is */ }
  return data;
}

/** Forgets what is in memory (tests start from a clean sandbox). */
export function resetHome() { memo = null; }
