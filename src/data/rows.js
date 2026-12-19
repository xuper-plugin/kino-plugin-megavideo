// The data the views draw, read from the local catalog (kino.catalog + kino.storage): title records and cards, the curated rows,
// the "Seguir viendo" history, the genre buckets and the titles hidden because their copies all failed here. No UI and no
// import of plugin.js: the screens (src/ui) and the plugin both build on it.
import { status } from "../catalog/sync.js";
import { pick } from "../catalog/lists.js";
import { isCode, nameOf, codesOf } from "../genres.js";

export const isEs = () => !/^en/i.test(String(kino.lang || ""));
export const MIN_GENRE = 3; // a genre row needs at least this many titles
export const GET_BATCH = 500; // kino.catalog.get's most ids per call
export const HOME_ROW = 12; // titles in a row
export const MIN_OK = 6; // a row with fewer verified titles is completed with the newest of the rest
export const ROW_SPARE = 12; // ids a row reads past HOME_ROW, so that the titles it leaves out (no id, no poster) are made up by the next ones
export const SLIDES = 8; // slides kept from the candidates (the hero shows at most 5)
export const SLIDE_CANDIDATES = 24; // of each kind (ok, then the rest) read to find the slides with a backdrop
export const FAILED_KEY = "noCopy"; // [[title id, when]] the titles whose copies all failed on this phone
export const FAILED_DAYS = 7;
export const FAILED_MAX = 500;

export function stored(name, fallback) {
  try { const v = kino.storage.get(name); return v ? JSON.parse(v) : fallback; } catch { return fallback; }
}

/** The titles whose copies all failed here lately, as a Set of ids (the ones older than FAILED_DAYS are forgotten). */
export function failedList() {
  const l = stored(FAILED_KEY, []);
  const from = Date.now() - FAILED_DAYS * 86400000;
  return Array.isArray(l) ? l.filter((x) => Array.isArray(x) && Number(x[1]) > from) : [];
}
export const hiddenSet = () => new Set(failedList().map((x) => String(x[0])));
export function noteFailed(id) {
  try {
    const l = failedList().filter((x) => String(x[0]) !== id);
    l.push([id, Date.now()]);
    l.sort((a, b) => Number(b[1]) - Number(a[1]));
    kino.storage.set(FAILED_KEY, JSON.stringify(l.slice(0, FAILED_MAX)));
  } catch { /* storage refused: the title just shows again */ }
}
export function forgetFailed(id) {
  try {
    const l = failedList();
    if (l.some((x) => String(x[0]) === id)) kino.storage.set(FAILED_KEY, JSON.stringify(l.filter((x) => String(x[0]) !== id)));
  } catch { /* no storage */ }
}

/** A bucket of lists.js: [okIds, restIds]; an install that has none of its own (older) uses the plain list as its rest. */
export const bucketOf = (B, key) => (Array.isArray(B[key]) && B[key].length === 2 ? B[key] : [[], []]);
export function recentBucket(B, kind) {
  if (Array.isArray(B[kind])) return bucketOf(B, kind);
  return [[], stored(kind === "s" ? "recentS" : "recentM", []).slice(0, 300)];
}
export const unique = (ids) => [...new Set(ids)];

/** kino.catalog.get for any number of ids (at most GET_BATCH per call). */
export async function getAll(ids) {
  const out = [];
  for (let at = 0; at < ids.length; at += GET_BATCH) out.push(...(await kino.catalog.get(ids.slice(at, at + GET_BATCH))));
  return out;
}

/** Title records ("t:<id>" data plus `i`) for some ids, in the order asked; the ones the catalog lacks are left out. */
export async function titles(ids) {
  const out = new Map();
  for (const it of await getAll(ids.map((i) => "t:" + i))) if (it && it.data && /^t:[^:]+$/.test(it.id)) out.set(it.id.slice(2), { ...it.data, i: it.id.slice(2) });
  return ids.map((i) => out.get(String(i))).filter(Boolean);
}

export const num = (x) => { const n = Number(x); return Number.isFinite(n) ? n : undefined; };
export const yearOf = (y) => { const n = num(y); return n !== undefined && n >= 1900 && n <= new Date().getFullYear() + 1 ? String(Math.trunc(n)) : undefined; }; // text: Kino drops a numeric year
export const idsOf = (m) => {
  const ids = {};
  const tm = num(m.tm);
  if (tm !== undefined && tm > 0) ids.tmdb = tm;
  if (/^tt\d{5,10}$/.test(String(m.im || ""))) ids.imdb = m.im;
  return ids;
};
/** A title's genre names in the language (its `g` is codes: genres.js). */
export const genresOf = (m) => codesOf(m.g).map((c) => nameOf(c, isEs()));

/** A title TMDB knows (a TMDB or an IMDb id), and one a Home row shows: such a title with a poster. */
export const hasId = (m) => Object.keys(idsOf(m)).length > 0;
export const shown = (m) => !!m.p && hasId(m);

/** A card from a title record. */
export function card(m) {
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

export const cards = async (ids) => (await titles(ids)).map(card);

// ---- the curated rows (index.home, kept by sync): Tendencias, Nuevos capítulos, Estrenos, Las más vistas ----

export const HOME_ROW_NAMES = {
  1: ["Tendencias", "Trending"], 2: ["Películas en tendencia", "Trending movies"], 3: ["Series en tendencia", "Trending series"],
  4: ["Nuevos capítulos este mes", "New episodes this month"], 5: ["Estrenos", "New releases"], 6: ["Series estrenadas este mes", "Series premiering this month"],
  7: ["Las más vistas: películas", "Most watched: movies"], 8: ["Las más vistas: series", "Most watched: series"],
};
export const HOME_ROW_KIND = { 2: "m", 5: "m", 7: "m", 3: "s", 4: "s", 6: "s", 8: "s" }; // row 1 mixes both
export const MIN_CURATED = 4; // a curated row needs this many titles that can be shown

export const curatedRows = () => { const h = stored("home", null); return h && Array.isArray(h.rows) ? h.rows.filter((x) => x && HOME_ROW_NAMES[x.r] && Array.isArray(x.ids)) : []; };

/**
 * The curated rows as specs, first on Home and on the movies / series tabs. `kind` ("m" | "s"): a tab's, which keeps the
 * rows of that kind and the kind's titles of the mixed one; none: Kino's home, everything. A row shows only titles that are
 * imported and not hidden, and only when there are MIN_CURATED of them (dress checks that once it has read the titles).
 */
export function curatedSpecs(hidden, kind) {
  const specs = [];
  for (const { r, ids } of curatedRows()) {
    if (kind && HOME_ROW_KIND[r] && HOME_ROW_KIND[r] !== kind) continue;
    const [es, en] = HOME_ROW_NAMES[r];
    specs.push({ id: "home." + r, title: es, titleEn: en, ref: `browse:h:${kind || "a"}:${r}`, ids: ids.map(String).filter((i) => !hidden.has(i)), only: kind || "", min: MIN_CURATED });
  }
  return specs;
}

// ---- "Seguir viendo": the plugin's own history (no library permission) ----

export const SEEN_KEY = "seen1"; // [{ id, kind: "m" | "s", s?, e?, at }]: what played, newest first, a series by its latest episode
export const SEEN_MAX = 40;
export const seenList = () => { const l = stored(SEEN_KEY, []); return Array.isArray(l) ? l.filter((x) => x && typeof x.id === "string") : []; };

/** A play that gave a stream: the title goes first (a series with the episode that played; Kino may preload the next one). */
export function noteSeen(p) {
  try {
    const [s, e] = p.kind === "s" ? p.key.split(".").map(Number) : [];
    const entry = { id: p.id, kind: p.kind, ...(p.kind === "s" && Number.isFinite(s) && Number.isFinite(e) ? { s, e } : {}), at: Date.now() };
    kino.storage.set(SEEN_KEY, JSON.stringify([entry, ...seenList().filter((x) => x.id !== p.id)].slice(0, SEEN_MAX)));
  } catch { /* storage refused: the row just misses it */ }
}

/** The "Seguir viendo" row's spec: the titles of `kind` (a tab's) and of `cats` (a category tab's), a series with its episode as a badge. */
export function seenSpec(hidden, kind, cats) {
  const list = seenList().filter((x) => !hidden.has(x.id));
  const badges = {};
  for (const x of list) if (x.kind === "s" && x.s != null && x.e != null) badges[x.id] = (isEs() ? "T" : "S") + `${x.s} · E${x.e}`;
  // `bare`: what played stays in it even with no TMDB / IMDb id or no poster (every other row shows only titles with both)
  return { id: "seen", title: "Seguir viendo", titleEn: "Continue watching", ids: list.map((x) => x.id), only: kind || "", has: cats || null, min: 1, badges, bare: true };
}

/** "T2 · E5" of a series' latest episode (its record's episode keys "S.E"), or "" for a movie or a record with none kept in it. */
export function latestBadge(m) {
  if (!m || m.k !== "s" || typeof m.e !== "string") return "";
  let best = null;
  for (const k of m.e.split(",")) {
    const [a, b] = k.split(".").map(Number);
    if (Number.isFinite(a) && Number.isFinite(b) && (!best || a > best[0] || (a === best[0] && b > best[1]))) best = [a, b];
  }
  return best ? (isEs() ? "T" : "S") + `${best[0]} · E${best[1]}` : "";
}

/**
 * A row's ids, of a bucket: the ok ones first, completed with the newest when there are few; never a title that failed here.
 * ROW_SPARE more than a row shows: dress leaves out the titles with no id or no poster and keeps the first HOME_ROW of the others.
 */
export const rowIds = (bucket, hidden) => pick(bucket, hidden, HOME_ROW + ROW_SPARE, MIN_OK);

/** The genre codes (after `prefix`) of the buckets, the most populated first, with at least `min` titles. */
export function genreNames(B, prefix, min = MIN_GENRE) {
  const size = (code) => { const [o, r] = bucketOf(B, prefix + code); return o.length + r.length; };
  const codes = [];
  for (const k of Object.keys(B)) if (k.startsWith(prefix) && isCode(Number(k.slice(prefix.length)))) codes.push(Number(k.slice(prefix.length)));
  return [...new Set(codes)].map((code) => ({ code, n: size(code) })).filter((x) => x.n >= min)
    .sort((x, y) => y.n - x.n || x.code - y.code).map((x) => x.code);
}
export const genreSpec = (code, ref, ids) => ({ id: "genre." + code, title: nameOf(code, true), titleEn: nameOf(code, false), ref, ids });

/**
 * Rows from specs { id, title, titleEn, ref, ids } and the slides from candidate ids (ok first, then the newest): every title
 * is read once. A row shows only titles with a TMDB or IMDb id and a poster (the rule of every Home famili makes: a title
 * TMDB does not know, or a card with no picture, stays out), unless its spec says `bare` ("Seguir viendo"). Slides: the first
 * SLIDES candidates with a backdrop (and an id).
 */
export async function dress(specs, candidates = []) {
  const all = unique([...specs.flatMap((r) => r.ids), ...candidates]);
  const byId = new Map((await titles(all)).map((m) => [m.i, m]));
  const cardsOf = (ids) => ids.map((i) => byId.get(i)).filter(Boolean).map(card);
  const fits = (spec, i) => { const m = byId.get(i); return !!m && (spec.bare || shown(m)) && (!spec.only || m.k === spec.only) && (!spec.has || codesOf(m.g).some((c) => spec.has.includes(c))); };
  const rows = specs.map(({ ids, only, has, min, badges, badge, max, bare, ...r }) => {
    const spec = { only, has, bare };
    const items = ids.filter((i) => fits(spec, i)).slice(0, max || HOME_ROW).map((i) => {
      const m = byId.get(i);
      const b = badges && badges[i] ? badges[i] : badge ? badge(m) : "";
      return b ? { ...card(m), badges: [b] } : card(m);
    });
    return { ...r, items, need: min || 1 };
  }).filter((r) => r.items.length >= r.need).map(({ need, ...r }) => r);
  // a title that left the catalog leaves the history too
  // not while a base is coming in (the titles may just not be there yet), nor when no title at all was found (Kino emptied the catalog)
  if (status().ready && !status().importing && byId.size > 0 && specs.some((s) => s.id === "seen")) {
    const seen = seenList();
    const kept = seen.filter((x) => byId.has(x.id) || !specs.find((s) => s.id === "seen").ids.includes(x.id));
    if (kept.length !== seen.length) { try { kino.storage.set(SEEN_KEY, JSON.stringify(kept)); } catch { /* no storage */ } }
  }
  const slides = candidates.map((i) => byId.get(i)).filter((m) => m && m.b && hasId(m)).slice(0, SLIDES).map(card);
  return { rows, slides, byId };
}
/** The ids a slider reads: ok first, then the newest, hidden ones left out. */
export function slideIds(bucket, hidden) {
  const [o, r] = bucket;
  const keep = (l) => (hidden ? l.filter((i) => !hidden.has(i)) : l).slice(0, SLIDE_CANDIDATES);
  return [...keep(o), ...keep(r)];
}

