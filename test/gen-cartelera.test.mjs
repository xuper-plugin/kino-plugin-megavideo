import test from "node:test";
import assert from "node:assert/strict";
import { createCipheriv, createHash, randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { gunzipSync, gzipSync } from "node:zlib";
import os from "node:os";
import path from "node:path";
import { airedSeries, bogotaDay, buildDates, buildHero, buildRows, buildTop10, cardMap, makeTmdb, run } from "../scripts/gen-cartelera.mjs";

// 02:00 UTC is still the 25th in Bogotá
const NOW = Date.parse("2026-12-26T02:00:00Z"), TODAY = "2026-12-25";
const rec = (i, k, tm, extra = {}) => ({ id: `t:${i}`, data: { k, t: "T" + i, tm, p: `/p${i}.jpg`, b: `/b${i}.jpg`, y: 2026, ...extra } });
const asMap = (list) => new Map(list.map((r) => [r.id, r]));
// 80 movies (tmdb 1..80, ref m:1..80) and 80 series (tmdb 1..80, ref s:101..180) with episodes 2.4 and 2.5
const RECORDS = Array.from({ length: 80 }, (_, j) => [rec(j + 1, "m", j + 1), rec(j + 101, "s", j + 1, { e: "2.4,2.5" })]).flat();
const BY = cardMap(asMap(RECORDS));
const ids = (n, from = 1) => Array.from({ length: n }, (_, j) => from + j);
const results = (list, extra = {}) => ({ results: list.map((id) => ({ id, popularity: 1000 - id, genre_ids: [18], original_language: "en", release_date: "2026-12-01", ...extra })), total_pages: 1 });
const ep = (s, e, air_date) => ({ season_number: s, episode_number: e, air_date });

/** A TMDB where every list has titles 1..40 and every series aired 2.5 on `aired`. */
const fake = ({ aired = TODAY, lists = () => ids(40), show, season } = {}) => async (what, query = {}) => {
  if (what.startsWith("discover/")) return results(lists(what.slice(9), query));
  if (what.startsWith("trending/")) return { results: results(lists("trending", query)).results.map((x) => ({ ...x, media_type: x.id % 2 ? "movie" : "tv" })), total_pages: 1 };
  if (what.includes("/season/")) return { episodes: season || [] };
  return show ? show(Number(what.slice(3))) : { last_episode_to_air: ep(2, 5, aired), seasons: [{ season_number: 2, air_date: "2026-11-01" }] };
};
const ctx = (tmdb) => ({ by: BY, tmdb, now: NOW, log: () => {} });

test("cartelera: la fecha es la de Bogotá; las claves de episodios salen de las páginas", () => {
  assert.equal(bogotaDay(NOW), TODAY);
  assert.equal(bogotaDay(NOW, 1), "2026-12-24");
  const by = cardMap(asMap([rec(7, "s", 70, { n: 2 }), { id: "t:7:k0", data: { e: "1.9,2.1" } }, { id: "t:7:k1", data: { e: "2.3" } }]));
  assert.deepEqual([...by.episodes.get("s:7")], ["1.9", "2.1", "2.3"]);
});

test("cartelera: hero con 2 películas y 1 serie, orden por popularidad, etiquetas y líneas", async () => {
  const lists = (kind) => (kind === "movie" ? ids(10, 10) : ids(10));
  const tmdb = fake({ lists });
  const recent = await airedSeries(ctx(tmdb), "2026-12-15", TODAY);
  const hero = await buildHero({ ...ctx(tmdb), recent });
  // series 1..3 are more popular than any movie: the two movies keep their place
  assert.deepEqual(hero.map((h) => h.card.ref), ["s:101", "s:102", "s:103", "m:10", "m:11"]);
  assert.deepEqual([hero[0].tag, hero[0].tagEn, hero[0].line, hero[0].lineEn], ["CAPÍTULO NUEVO", "NEW EPISODE", "Drama · T2 · E5", "Drama · S2 · E5"]);
  assert.deepEqual([hero[3].tag, hero[3].tagEn, hero[3].line], ["RECIÉN ESTRENADA", "JUST RELEASED", "Drama · 2026"]);
  assert.equal(hero[0].card.poster, "https://image.tmdb.org/t/p/w780/p101.jpg");
  assert.equal(hero[0].card.backdrop, "https://image.tmdb.org/t/p/w1280/b101.jpg");

  // a site's own thumbnail (130 x 190) gives way to TMDB's poster; with none on TMDB it stays
  const thumb = "https://sitio.example/130x190/uno.jpg", small = { ...BY, m: new Map([...BY.m].map(([k, c]) => [k, { ...c, poster: thumb }])) };
  const posters = async (path) => (await buildTop10({ ...ctx(async (w, q) => { const d = await tmdb(w, q); return { ...d, results: d.results.map((x) => ({ ...x, poster_path: path })) }; }), by: small }))
    .filter((c) => c.ref.startsWith("m:")).map((c) => c.poster);
  assert.deepEqual([...new Set(await posters("/grande.jpg"))], ["https://image.tmdb.org/t/p/w342/grande.jpg"]);
  assert.deepEqual([...new Set(await posters(null))], [thumb]);

  const season = fake({ show: () => ({ last_episode_to_air: ep(2, 5, TODAY), seasons: [{ season_number: 2, air_date: "2026-12-20" }] }) });
  const fresh = await buildHero({ ...ctx(season), recent: await airedSeries(ctx(season), "2026-12-15", TODAY) });
  assert.equal(fresh.find((h) => h.card.kind === "series").tag, "TEMPORADA NUEVA");

  const week = async (what, q) => (what === "discover/movie" ? results([1], { release_date: "2026-12-20" }) : fake()(what, q));
  assert.equal((await buildHero({ ...ctx(week), recent: [] }))[0].tag, "ESTRENO DE LA SEMANA");
});

test("cartelera: capítulo que el catálogo no tiene deja la serie fuera; la temporada encuentra el que sí", async () => {
  const lacks = fake({ show: () => ({ last_episode_to_air: ep(2, 6, TODAY) }) });
  assert.deepEqual(await airedSeries(ctx(lacks), TODAY, TODAY), []);
  assert.ok((await buildDates(ctx(lacks))).every((d) => d.items.every((c) => c.kind === "movie")));
  assert.ok((await buildHero({ ...ctx(lacks), recent: [] })).every((h) => h.card.kind === "movie"));
  // aired again since: the day's episode comes from the season
  const again = fake({ show: () => ({ last_episode_to_air: ep(2, 6, TODAY) }), season: [ep(2, 5, "2026-12-18"), ep(2, 6, TODAY)] });
  assert.equal((await airedSeries(ctx(again), "2026-12-18", "2026-12-18"))[0].card.badge, "T2 · E5");
});

test("cartelera: fechas alternan, máx 12, un título solo en su día más nuevo y día con menos de 3 fuera", async () => {
  const tmdb = async (what, q) => {
    const day = q["release_date.gte"] || q["air_date.gte"];
    if (what === "discover/movie") return results(day === TODAY ? ids(10) : day === "2026-12-24" ? ids(13) : day === "2026-12-23" ? ids(2, 20) : []);
    if (what === "discover/tv") return results(day === TODAY ? ids(10) : []);
    return fake()(what, q);
  };
  const dates = await buildDates(ctx(tmdb));
  assert.deepEqual(dates.map((d) => d.day), [TODAY, "2026-12-24"]);
  assert.deepEqual(dates[0].items.slice(0, 4).map((c) => c.ref), ["m:1", "s:101", "m:2", "s:102"]);
  assert.equal(dates[0].items.length, 12);
  assert.equal(dates[0].items[1].badge, "T2 · E5");
  // the 13 of the 24th minus the 6 already shown on the 25th
  assert.deepEqual(dates[1].items.map((c) => c.ref), ids(7, 7).map((i) => `m:${i}`));
});

test("cartelera: top10 exacto o vacío, sin géneros excluidos", async () => {
  assert.equal((await buildTop10(ctx(fake()))).length, 10);
  assert.deepEqual(await buildTop10(ctx(fake({ lists: () => ids(9) }))), []);
  const news = async () => ({ results: results(ids(20), { genre_ids: [10763] }).results.map((x) => ({ ...x, media_type: "movie" })) });
  assert.deepEqual(await buildTop10(ctx(news)), []);
});

test("cartelera: filas en orden, sin repetir, con menos de 6 fuera", async () => {
  const hero = [{ card: BY.s.get(1) }];
  const lists = (kind, q) => (q.with_networks === "2552" ? ids(5) : q.with_networks === "49|3186" ? ids(8) : ids(40));
  const rows = await buildRows({ ...ctx(fake({ lists })), recent: [], hero });
  assert.deepEqual(rows.map((r) => r.id), ["anime", "netflix", "hbo", "kdramas", "cine", "best", "miedo", "familia"]);
  assert.ok(rows.every((r) => r.items.length >= 6 && r.items.length <= 30));
  assert.deepEqual([rows[0].wide, rows[3].wide], [true, undefined]);
  assert.equal(rows[0].items[0].ref, "s:102"); // the hero's is not repeated
  assert.equal(rows[1].items[0].ref, "s:108"); // nor anime's first six
  assert.equal(rows[2].items[0].ref, "s:101"); // hbo would keep under 6: it repeats
});

test("cartelera: reintenta 3 veces, sin la clave en el error ni en la caché, y no pregunta dos veces", async () => {
  let tries = 0;
  const bad = makeTmdb({ tmdb: "SECRET", wait: async () => {}, fetch: async (url) => { tries++; throw new Error(url); } });
  await assert.rejects(bad("tv/1"), (e) => !e.message.includes("SECRET"));
  assert.equal(tries, 3);
  const cache = {};
  const good = makeTmdb({ tmdb: "SECRET", cache, fetch: async () => { tries++; return { ok: true, json: async () => ({ id: 1 }) }; } });
  await good("tv/1", { language: "es-MX" });
  await good("tv/1", { language: "es-MX" });
  assert.equal(tries, 4);
  assert.ok(!JSON.stringify(cache).includes("SECRET"));
});

// a fake published catalog
const key = randomBytes(32);
function seal(name, doc) {
  const iv = randomBytes(12), c = createCipheriv("aes-256-gcm", key, iv);
  const body = Buffer.concat([c.update(gzipSync(JSON.stringify(doc))), c.final(), c.getAuthTag()]);
  return { body, file: { name, iv: iv.toString("hex"), sha256: createHash("sha256").update(body).digest("hex") } };
}
const part = seal("part", { upsert: RECORDS });
const served = { "index-v3.json": Buffer.from(JSON.stringify({ schema: 3, base: { seq: 1, parts: [part.file] } })), part: part.body };
const fakeFetch = (tmdb) => async (url) => {
  if (!url.includes("themoviedb")) return { ok: true, arrayBuffer: async () => served[url.split("/").pop()] };
  const u = new URL(url);
  return { ok: true, json: async () => tmdb(u.pathname.slice(3), Object.fromEntries(u.searchParams)) };
};

test("cartelera: se escribe solo si alcanza, con la forma fija y la caché al lado", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "cartelera-"));
  const out = path.join(dir, "cartelera.json.gz"), logs = [];
  const opts = { out, keyHex: key.toString("hex"), tmdb: "SECRET", now: NOW, log: (s) => logs.push(s) };
  assert.equal(await run({ ...opts, fetch: fakeFetch(fake({ lists: () => [] })) }), false);
  assert.ok(!existsSync(out));
  rmSync(path.join(dir, "cartelera_cache.json"));
  // a different list per day, so that 3 days survive the "newest day only" rule
  const lists = (kind, q) => {
    const day = q["release_date.gte"] || (q["air_date.gte"] === q["air_date.lte"] && q["air_date.gte"]);
    return day ? ids(5, (Number(day.slice(-2)) - 19) * 8) : ids(40);
  };
  assert.equal(await run({ ...opts, fetch: fakeFetch(fake({ lists })) }), true);
  const doc = JSON.parse(gunzipSync(readFileSync(out)));
  assert.deepEqual(Object.keys(doc), ["v", "at", "hero", "top10", "dates", "rows"]);
  assert.equal(doc.hero.length, 5);
  assert.equal(doc.top10.length, 10);
  assert.ok(doc.dates.length >= 3 && doc.rows.length >= 6);
  assert.ok(!readFileSync(path.join(dir, "cartelera_cache.json"), "utf8").includes("SECRET"));
  assert.ok(!logs.join("\n").includes("SECRET"));
  rmSync(dir, { recursive: true });
});

test("a re-release of an old movie is not a premiere, and the hero takes no local hit of another country", async () => {
  const asked = [], answer = fake();
  await buildDates(ctx(async (what, q) => { asked.push(q || {}); return answer(what, q); }));
  const movies = asked.filter((q) => q["release_date.gte"]);
  assert.ok(movies.length && movies.every((q) => q["primary_release_date.gte"] > "2026-05-01" && q["primary_release_date.gte"] < q["release_date.gte"]));
  const polish = async (what, q) => (what === "discover/movie" ? results([1, 2], { original_language: "pl" }) : answer(what, q));
  assert.deepEqual(await buildHero({ ...ctx(polish), recent: [] }), []);
});
