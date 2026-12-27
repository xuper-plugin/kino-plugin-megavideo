// The "La cartelera" Home (cartelera.json.gz): a hero, the day's top 10, the releases of the last 7 days and themed rows, all made
// of titles of the published catalog (schema 3), so every one of them plays.
//   node scripts/gen-cartelera.mjs <out cartelera.json.gz> <catalog key file (hex)> <tmdb key file>
// TMDB answers are kept for the Bogotá day in cartelera_cache.json next to the output. A query that fails 3 times only drops its
// part; below the minimum quality the script exits 1 and writes nothing (the last file stays).
// Output: { v:1, at, hero:[{ card, tag, tagEn, line, lineEn }], top10:[card], dates:[{ day, items }],
//           rows:[{ id, title, titleEn, wide?, items }] }.
import { readFileSync, writeFileSync, renameSync } from "node:fs";
import { createDecipheriv, createHash } from "node:crypto";
import { gunzipSync, gzipSync } from "node:zlib";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const HOSTS = ["https://router.xkplugins.site/", "https://raw.githubusercontent.com/xuper-plugin/kino-plugin-megavideo/data/"];
const IMG = "https://image.tmdb.org/t/p/";
const DAY = 86400000, BOGOTA = 5 * 3600000;
const EXCLUDED = [10763, 10767, 10764, 10766]; // news, talk, reality, soap
const MAX_PAGES = 5, MAX_SERIES = 40, MIN_ROW = 6, MAX_ROW = 30, MAX_HERO = 5, TOP = 10, DAYS = 7, MIN_DAY = 3, MAX_DAY = 12;
const MIN_HERO = 3, MIN_DATES = 3, MIN_ROWS = 6;

/** TMDB genre id -> [es, en]. */
const GENRES = {
  28: ["Acción", "Action"], 12: ["Aventura", "Adventure"], 16: ["Animación", "Animation"], 35: ["Comedia", "Comedy"], 80: ["Crimen", "Crime"],
  99: ["Documental", "Documentary"], 18: ["Drama", "Drama"], 10751: ["Familia", "Family"], 14: ["Fantasía", "Fantasy"], 36: ["Historia", "History"],
  27: ["Terror", "Horror"], 10402: ["Música", "Music"], 9648: ["Misterio", "Mystery"], 10749: ["Romance", "Romance"],
  878: ["Ciencia ficción", "Science Fiction"], 10770: ["Película de TV", "TV Movie"], 53: ["Suspenso", "Thriller"], 10752: ["Bélica", "War"],
  37: ["Western", "Western"], 10759: ["Acción y aventura", "Action & Adventure"], 10762: ["Infantil", "Kids"],
  10765: ["Fantasía", "Sci-Fi & Fantasy"], 10768: ["Guerra y política", "War & Politics"],
};

// ---- the catalog ----

const image = (p, size) => {
  if (typeof p !== "string" || !p) return undefined;
  if (p.startsWith("/")) return IMG + size + p;
  return p.startsWith(IMG) ? IMG + size + p.slice(p.indexOf("/", IMG.length)) : p;
};

/** Half of the catalog's posters are the sites' own thumbnails (130 x 190, a blur as the hero): TMDB's, when it has one. */
const sharp = (card, x) => (card.poster.startsWith(IMG) || !x.poster_path ? card : { ...card, poster: image(x.poster_path, "w342") });

/** The catalog's t: records (id -> record) -> tmdb -> Card per kind ("m", "s"), and a series' episode keys "S.E" by ref. Only with a poster. */
export function cardMap(records) {
  const by = { m: new Map(), s: new Map(), episodes: new Map() };
  for (const r of records.values()) {
    const d = r.data, m = /^t:([^:]+)$/.exec(r.id);
    if (!m || !d || !d.t) continue;
    const i = m[1], k = d.k === "s" ? "s" : "m", tm = Number(d.tm), poster = image(d.p, "w342");
    if (!(tm > 0) || !poster || by[k].has(tm)) continue;
    const y = Math.trunc(Number(d.y)), backdrop = image(d.b, "w780");
    const card = { id: k + i, ref: `${k}:${i}`, title: d.t, kind: k === "s" ? "series" : "movie",
      ...(y >= 1900 && { year: String(y) }), poster, ...(backdrop && { backdrop }),
      ids: { tmdb: tm, ...(/^tt\d{5,10}$/.test(String(d.im || "")) && { imdb: d.im }) } };
    by[k].set(tm, card);
    if (k !== "s") continue;
    // a long series keeps its episode keys in pages t:<i>:k<j>
    let keys = typeof d.e === "string" ? d.e : "";
    for (let j = 0; j < Number(d.n || 0); j++) keys += "," + (records.get(`t:${i}:k${j}`)?.data?.e || "");
    by.episodes.set(card.ref, new Set(keys.split(",").filter(Boolean)));
  }
  return by;
}

function openPart(body, keyHex, ivHex) {
  const d = createDecipheriv("aes-256-gcm", Buffer.from(keyHex, "hex"), Buffer.from(ivHex, "hex"));
  d.setAuthTag(body.subarray(body.length - 16));
  return JSON.parse(gunzipSync(Buffer.concat([d.update(body.subarray(0, body.length - 16)), d.final()])).toString("utf8"));
}

/** A file of the catalog from the first host that has it. */
async function download(fetch, name, check, timeout) {
  let last;
  for (const host of HOSTS) {
    try {
      const r = await fetch(host + name, { signal: AbortSignal.timeout(timeout) });
      if (!r.ok) throw new Error(`${r.status} ${name}`);
      return check(Buffer.from(await r.arrayBuffer()));
    } catch (e) { last = e; }
  }
  throw last;
}

/** index-v3.json, its base parts and the chunks after them -> the t: records (a chunk's upsert replaces, its remove drops). */
export async function loadCatalog({ keyHex, fetch = globalThis.fetch, log = () => {} }) {
  const ix = await download(fetch, "index-v3.json", (b) => {
    const d = JSON.parse(b.toString("utf8"));
    if (d.schema !== 3 || !d.base || !Array.isArray(d.base.parts)) throw new Error("not a schema 3 index");
    return d;
  }, 30000);
  const records = new Map();
  const apply = async (file) => {
    const body = await download(fetch, file.name, (b) => {
      if (createHash("sha256").update(b).digest("hex") !== file.sha256) throw new Error(`bad hash ${file.name}`);
      return b;
    }, 120000);
    const doc = openPart(body, keyHex, file.iv);
    for (const id of doc.remove || []) records.delete(id);
    for (const r of doc.upsert || []) if (typeof r?.id === "string" && r.id.startsWith("t:")) records.set(r.id, r);
    log(`${file.name}: ${(doc.upsert || []).length} upserts, ${(doc.remove || []).length} removes`);
  };
  for (const p of ix.base.parts) await apply(p);
  let seq = Number(ix.base.seq) || 0;
  for (const c of [...(ix.chunks || [])].sort((a, b) => a.from - b.from || a.to - b.to)) {
    if (!(Number(c.to) > seq)) continue;
    seq = Number(c.to);
    await apply(c);
  }
  return records;
}

// ---- TMDB ----

/** famili's central TMDB base ({ t, db }), for its shared rate slot; null when it is not there. */
async function loadCentral() {
  try {
    const t = await import(pathToFileURL(path.join(os.homedir(), "tmdb-db", "tmdb-db.mjs")).href);
    return { t, db: t.open(t.DB_FILE) };
  } catch { return null; }
}

/** get(path, query) -> TMDB's JSON, 3 tries, kept in `cache`. The error never carries the address (it has the key). */
export function makeTmdb({ tmdb, central = null, cache = {}, fetch = globalThis.fetch, wait = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  return async (what, query = {}) => {
    const key = `${what}?${new URLSearchParams(query)}`;
    if (cache[key]) return cache[key];
    let status = "";
    for (let i = 1; i <= 3; i++) {
      try {
        if (central) await central.t.slot(central.db); // one request every 260 ms for every generator on famili
        const r = await fetch(`https://api.themoviedb.org/3/${what}?${new URLSearchParams({ api_key: tmdb, ...query })}`, { signal: AbortSignal.timeout(30000) });
        if (!r.ok) throw new Error(String(r.status));
        return (cache[key] = await r.json());
      } catch (e) { status = /^\d+$/.test(e.message) ? e.message : e.name; }
      if (i < 3) await wait(1000 * i);
    }
    throw new Error(`TMDB ${what}: ${status}`);
  };
}

// ---- the pieces ----

/** The date in Bogotá (UTC-5), `ago` days back. */
export const bogotaDay = (now, ago = 0) => new Date(now - BOGOTA - ago * DAY).toISOString().slice(0, 10);

const wanted = (x) => !(x.genre_ids || []).some((g) => EXCLUDED.includes(g));

/** The catalog's titles of one list, in TMDB's order: [{ card, x (TMDB's result) }], up to `max`; [] when a page fails. */
async function collect({ by, tmdb, log }, what, query, max, pages = MAX_PAGES) {
  const out = new Map(), kind = what.endsWith("/tv") ? "tv" : what.endsWith("/movie") ? "movie" : null;
  try {
    for (let page = 1; page <= pages && out.size < max; page++) {
      const d = await tmdb(what, { language: "es-MX", ...query, page: String(page) });
      for (const x of d.results || []) {
        const k = kind || x.media_type;
        const c = k === "tv" ? by.s.get(x.id) : k === "movie" ? by.m.get(x.id) : undefined;
        if (c && wanted(x) && out.size < max && !out.has(c.ref)) out.set(c.ref, { card: sharp(c, x), x });
      }
      if (page >= (d.total_pages || 1)) break;
    }
  } catch (e) { log(`${what} skipped: ${e.message}`); return []; }
  return [...out.values()];
}

const discover = (ctx, kind, params, max, pages) => collect(ctx, `discover/${kind}`, { sort_by: "popularity.desc", ...params }, max, pages);

/** The latest episode aired between `from` and `to` that the catalog has: { season, episode, show }, or undefined. */
async function airedIn({ by, tmdb, log }, card, from, to) {
  const inRange = (e) => e && e.air_date >= from && e.air_date <= to;
  const keys = by.episodes.get(card.ref);
  const best = (list) => list.filter((e) => inRange(e) && keys?.has(`${e.season_number}.${e.episode_number}`))
    .sort((a, b) => b.season_number - a.season_number || b.episode_number - a.episode_number)[0];
  try {
    const show = await tmdb(`tv/${card.ids.tmdb}`, { language: "es-MX" });
    const last = show.last_episode_to_air, near = [last, show.next_episode_to_air].filter(inRange);
    let e = best(near);
    // it aired again since, or the catalog is behind within the range: the season tells the rest
    const season = near[0]?.season_number ?? (last?.air_date > to ? last.season_number : undefined);
    if (!e && season !== undefined) e = best((await tmdb(`tv/${card.ids.tmdb}/season/${season}`, { language: "es-MX" })).episodes || []);
    return e && { season: e.season_number, episode: e.episode_number, show };
  } catch (e) { log(`${card.ref}: ${e.message}`); }
}

const badged = (card, a) => ({ ...card, badge: `T${a.season} · E${a.episode}` });

/** Series with an episode between `from` and `to` that the catalog has, by popularity: the card carries the badge. */
export async function airedSeries(ctx, from, to) {
  const out = [];
  for (const { card, x } of await discover(ctx, "tv", { "air_date.gte": from, "air_date.lte": to }, MAX_SERIES)) {
    const aired = await airedIn(ctx, card, from, to);
    if (aired) out.push({ card: badged(card, aired), x, aired });
  }
  return out;
}

/** A local hit of another country (a Polish comedy) can top TMDB's popularity for a week: not for the biggest picture of the Home. */
const HERO_LANGS = new Set(["en", "es", "ja", "ko"]);

export async function buildHero({ recent, now, ...ctx }) {
  const today = bogotaDay(now), week = bogotaDay(now, 7), tenDays = bogotaDay(now, 10);
  const movies = (await discover(ctx, "movie", { "primary_release_date.gte": bogotaDay(now, 45), "primary_release_date.lte": today }, 20, 3))
    .filter((m) => m.card.backdrop && HERO_LANGS.has(m.x.original_language));
  const series = recent.filter((s) => s.card.backdrop);
  const popularity = (a, b) => (b.x.popularity || 0) - (a.x.popularity || 0);
  const sure = [...movies.slice(0, 2), ...series.slice(0, 1)];
  const rest = [...movies.slice(2), ...series.slice(1)].sort(popularity);
  return [...sure, ...rest].slice(0, MAX_HERO).sort(popularity).map(({ card, x, aired }) => {
    let tag, tagEn, tail, tailEn;
    if (aired) {
      const fresh = aired.show.seasons?.some((s) => s.season_number === aired.season && s.air_date >= tenDays);
      [tag, tagEn] = fresh ? ["TEMPORADA NUEVA", "NEW SEASON"] : ["CAPÍTULO NUEVO", "NEW EPISODE"];
      tail = card.badge;
      tailEn = `S${aired.season} · E${aired.episode}`;
    } else {
      [tag, tagEn] = x.release_date >= week ? ["ESTRENO DE LA SEMANA", "NEW THIS WEEK"] : ["RECIÉN ESTRENADA", "JUST RELEASED"];
      tail = tailEn = card.year || x.release_date?.slice(0, 4);
    }
    const genre = GENRES[(x.genre_ids || []).find((g) => GENRES[g])] || [];
    return { card: { ...card, poster: image(card.poster, "w780"), backdrop: image(card.backdrop, "w1280") },
      tag, tagEn, line: [genre[0], tail].filter(Boolean).join(" · "), lineEn: [genre[1], tailEn].filter(Boolean).join(" · ") };
  });
}

export async function buildTop10(ctx) {
  const found = await collect(ctx, "trending/all/day", {}, TOP);
  return found.length === TOP ? found.map((f) => f.card) : [];
}

export async function buildDates({ now, ...ctx }) {
  const out = [], used = new Set();
  for (let ago = 0; ago < DAYS; ago++) {
    const day = bogotaDay(now, ago);
    // primary date too: TMDB lists every re-release (Terminator 2, The Grinch at Christmas) under its day
    const movies = (await discover(ctx, "movie", { "release_date.gte": day, "release_date.lte": day, with_release_type: "2|3|4|5|6",
      "primary_release_date.gte": bogotaDay(now, ago + 200) }, MAX_SERIES, 3))
      .map((m) => m.card).filter((c) => !used.has(c.ref));
    const series = (await airedSeries(ctx, day, day)).map((s) => s.card).filter((c) => !used.has(c.ref));
    const items = [];
    for (let i = 0; i < Math.max(movies.length, series.length); i++) items.push(...[movies[i], series[i]].filter(Boolean));
    if (items.length < MIN_DAY) continue;
    items.length = Math.min(items.length, MAX_DAY);
    for (const c of items) used.add(c.ref);
    out.push({ day, items });
  }
  return out;
}

export async function buildRows({ recent, hero, now, ...ctx }) {
  const today = bogotaDay(now), since = (days) => bogotaDay(now, days);
  const released = (from, to = today) => ({ "primary_release_date.gte": from, "primary_release_date.lte": to });
  const row = (id, title, titleEn, kind, params, wide) => ({ id, title, titleEn, kind, params, wide });
  const specs = [
    row("anime", "Anime en cartelera", "Anime now playing", "tv", { with_original_language: "ja", with_genres: "16", "air_date.gte": since(60), "air_date.lte": today }, true),
    row("episodes", "Nuevos capítulos", "New episodes"),
    row("netflix", "Series de Netflix", "Netflix series", "tv", { with_networks: "213" }, true),
    row("hbo", "Series de HBO", "HBO series", "tv", { with_networks: "49|3186" }, true),
    row("apple", "Series de Apple TV+", "Apple TV+ series", "tv", { with_networks: "2552" }, true),
    row("kdramas", "K-dramas del momento", "Trending K-dramas", "tv", { with_original_language: "ko", with_genres: "18" }),
    row("cine", "Acaban de salir del cine", "Fresh from theaters", "movie", released(since(150), since(30))),
    row("best", "Las mejor calificadas", "Top rated", "movie", { "vote_count.gte": "5000", sort_by: "vote_average.desc" }),
    row("miedo", "Para no dormir", "Not for bedtime", "movie", { with_genres: "27", ...released(since(3 * 365)) }),
    row("familia", "Para ver en familia", "For the whole family", "movie", { with_genres: "16,10751", ...released(since(5 * 365)) }, true),
  ];
  const rows = [], shown = new Set(hero.map((h) => h.card.ref));
  for (const s of specs) {
    const all = (s.kind ? await discover(ctx, s.kind, s.params, 2 * MAX_ROW) : recent).map((f) => f.card);
    const others = all.filter((c) => !shown.has(c.ref));
    const items = (others.length >= MIN_ROW ? others : all).slice(0, MAX_ROW);
    if (items.length < MIN_ROW) continue;
    for (const c of items.slice(0, 6)) shown.add(c.ref);
    rows.push({ id: s.id, title: s.title, titleEn: s.titleEn, ...(s.wide && { wide: true }), items });
  }
  return rows;
}

/** Builds and writes `out`; false (nothing written) below the minimum quality. */
export async function run({ out, keyHex, tmdb: apiKey, central = null, fetch = globalThis.fetch, wait, now = Date.now(), log = () => {} }) {
  const by = cardMap(await loadCatalog({ keyHex, fetch, log }));
  log(`catalog: ${by.m.size} movies, ${by.s.size} series with a TMDB id and a poster`);
  const cacheFile = path.join(path.dirname(out), "cartelera_cache.json");
  const day = bogotaDay(now);
  let cache = {};
  try { const kept = JSON.parse(readFileSync(cacheFile, "utf8")); if (kept.day === day) cache = kept.answers; } catch { /* none yet, or broken: asked again */ }
  const ctx = { by, tmdb: makeTmdb({ tmdb: apiKey, central, cache, fetch, wait }), now, log };

  const recent = await airedSeries(ctx, bogotaDay(now, 10), day);
  const hero = await buildHero({ ...ctx, recent });
  const top10 = await buildTop10(ctx);
  const dates = await buildDates(ctx);
  const rows = await buildRows({ ...ctx, recent, hero });
  writeFileSync(cacheFile + ".tmp", JSON.stringify({ day, answers: cache }));
  renameSync(cacheFile + ".tmp", cacheFile);

  const counts = `${hero.length} hero, ${top10.length} top10, ${dates.length} dates, ${rows.length} rows`;
  if (hero.length < MIN_HERO || !top10.length || dates.length < MIN_DATES || rows.length < MIN_ROWS) { log(`cartelera not written: ${counts}`); return false; }
  writeFileSync(out + ".tmp", gzipSync(JSON.stringify({ v: 1, at: now, hero, top10, dates, rows })));
  renameSync(out + ".tmp", out);
  log(`cartelera: ${counts} -> ${out}`);
  return true;
}

if (process.argv[1] && process.argv[1].endsWith("gen-cartelera.mjs")) {
  const [out, keyFile, tmdbFile] = process.argv.slice(2);
  if (!out || !keyFile || !tmdbFile) { console.error("usage: node scripts/gen-cartelera.mjs <out.json.gz> <catalog key file> <tmdb key file>"); process.exit(2); }
  const central = await loadCentral();
  const ok = await run({ out, keyHex: readFileSync(keyFile, "utf8").trim(), tmdb: readFileSync(tmdbFile, "utf8").trim(), central, log: (s) => console.log(s) });
  process.exitCode = ok ? 0 : 1;
}
