// The content functions (home, browse, search, details, episodes, resolve) over a catalog loaded by sync's step()
// from a fake sealed release, with a fake resolver provider.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import { createKino } from "../sdk/kino-shim.mjs";
import { step } from "../src/catalog/sync.js";
import { ensureTitle } from "../src/catalog/titlefile.js";
import { key, release } from "./helpers.mjs";
import { home, browse, search, details, episodes, resolve } from "../src/plugin.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(readFileSync(join(root, "kino-plugin.json"), "utf8"));

const PRE = [
  ["https://voe.test/e/", "voe.test", null],
  ["https://dood.test/d/", "dood.test", "https://ref.test/"],
  ["https://mix.test/", "mix.test", null],
];
const IMG = ["https://img.test/p/", "https://img.test/b/"];
const MATRIX = {
  i: "1", k: "m", t: "Matrix", o: "The Matrix", y: 1999, tm: 603, im: "tt0133093", g: [10], p: [0, "1.jpg"], b: [1, "1.jpg"],
  s: [[0, "aaa", "E8"], [1, "bbb", "L4", 500], [2, "ccc", "L8", 900], [0, "ddd", "S8"]],
};
const ZAPP = { i: "90", k: "m", tm: 900090, t: "Zapp", y: 2020, g: [10], p: [0, "90.jpg"], s: [[0, "movie/3b5d1c50/1080p/index.m3u8", "LC"]] };
const DARK = {
  i: "2", k: "s", tm: 70523, t: "Dark", y: 2017, g: [15], p: [0, "2.jpg"],
  e: [[2, 1, [[0, "d21", "L8"]]], [1, 2, [[0, "d12a", "L8"], [1, "d12b", "E8"]]], [1, 1, [[0, "d11", "L8"]]]],
};
const OTRA = { i: "28", k: "s", tm: 900028, t: "Otra serie", y: 2020, g: [10], p: [0, "28.jpg"], e: [[1, 1, [[0, "o11", "L8"]]]] };
const fill = (n) => ({ i: String(n), k: "m", tm: 900000 + Number(n), t: `Relleno ${n}`, y: 2000, g: [15], p: [0, `${n}.jpg`], s: [[0, `f${n}`, "L8"]] });
const TITLES = [MATRIX, DARK, ...Array.from({ length: 25 }, (_, n) => fill(n + 3)), OTRA];

let dir;
test.before(() => { dir = mkdtempSync(join(tmpdir(), "mv-content-")); });
test.after(() => { delete globalThis.kino; rmSync(dir, { recursive: true, force: true }); });

/** A loaded catalog. `answers`: url -> resolver answer or Error; `resolver: false` = no resolver installed. */
async function setup({ answers = {}, resolver = true, config = {}, lang, titles = TITLES, pre = PRE, hosts } = {}) {
  const rel = release();
  const part = rel.put("base-1-part-00.json.gz.enc", { v: 1, type: "base", base: 1, part: 0, parts: 1, seq: 5, pre, img: IMG, titles }, { titles: titles.length });
  rel.setIndex({ schema: 1, cipher: "aes-256-gcm", head: 5, at: "2026-12-01T00:00:00Z", base: { id: 1, seq: 5, parts: [part] }, chunks: [], oldest: 5, ...(hosts ? { hosts } : {}) });
  const { kino } = createKino(manifest, { fetchImpl: rel.fetchImpl, storageFile: join(dir, `s-${randomBytes(4).toString("hex")}.json`), config, ...(lang ? { lang } : {}) });
  const calls = [];
  const plugins = { call: async (alias, call, arg) => {
    calls.push({ alias, call, arg });
    const a = answers[arg.url];
    if (a instanceof Error) throw a;
    return a || { streams: [{ url: "https://cdn.test/" + arg.url.split("/").pop() + ".m3u8", kind: "hls" }] };
  } };
  globalThis.kino = resolver ? { ...kino, plugins } : kino;
  for (let n = 0; n < 500; n++) if ((await step({ key })).done) break;
  rel.reset();
  return { rel, calls };
}

const refs = (items) => items.map((i) => i.ref);

test("home: recent movies and series with posters, then rows by genre", async () => {
  await setup();
  const rows = await home();
  assert.deepEqual(rows.map((r) => r.id).slice(0, 2), ["recent", "recentTv"]);
  assert.equal(rows[0].title, "Películas agregadas a MegaVideo");
  assert.equal(rows[0].ref, "browse:recent");
  assert.deepEqual(refs(rows[0].items).slice(0, 3), ["m:27", "m:26", "m:25"]);
  assert.deepEqual(refs(rows[1].items), ["s:28", "s:2"]);
  const first = rows[0].items[0];
  assert.equal(first.kind, "movie");
  assert.equal(first.poster, "https://img.test/p/27.jpg");
  assert.equal(first.title, "Relleno 27");
  const drama = rows.find((r) => r.id === "genre.15");
  assert.ok(drama, "a Drama row");
  assert.equal(drama.title, "Drama");
  assert.equal(drama.ref, "browse:g:a:15");
  assert.ok(drama.items.every((i) => i.poster));
  assert.ok(rows.every((r) => r.items.length > 0));
});

test("home on an empty catalog gives no rows", async () => {
  const { kino } = createKino(manifest, { fetchImpl: async () => new Response("no", { status: 404 }), storageFile: join(dir, "empty.json") });
  globalThis.kino = kino;
  assert.deepEqual(await home(), []);
});

test("browse: recent pages newest first, recentTv, a genre", async () => {
  await setup();
  const p1 = await browse("browse:recent", null);
  assert.equal(p1.items.length, 20);
  assert.equal(p1.items[0].ref, "m:27");
  assert.equal(p1.next, "20");
  const p2 = await browse("browse:recent", p1.next);
  assert.deepEqual(refs(p2.items), ["m:7", "m:6", "m:5", "m:4", "m:3", "m:1"]);
  assert.equal(p2.next, undefined);
  assert.deepEqual(refs((await browse("browse:recentTv", null)).items), ["s:28", "s:2"]);
  assert.deepEqual(refs((await browse("browse:genre:" + encodeURIComponent("Acción"), null)).items), ["s:28", "m:1"]);
  await assert.rejects(browse("browse:nope", null), (e) => e.code === "not_found");
});

test("search: only titles, found by name without accents; blank gives nothing", async () => {
  await setup();
  const r = await search({ q: "matrix" });
  assert.deepEqual(refs(r), ["m:1"]);
  assert.equal(r[0].year, "1999");
  assert.equal(r[0].poster, "https://img.test/p/1.jpg");
  assert.deepEqual(refs(await search("dark")), ["s:2"]);
  assert.deepEqual(refs(await search({ q: "OTRA SERIE" })), ["s:28"]);
  assert.deepEqual(await search({ q: "  " }), []);
  assert.deepEqual(await search({ q: "no existe nada así" }), []);
});

test("details: a movie and a series", async () => {
  await setup();
  const m = await details("m:1");
  assert.equal(m.title, "Matrix");
  assert.equal(m.originalTitle, "The Matrix");
  assert.equal(m.year, "1999");
  assert.deepEqual(m.genres, ["Acción"]);
  assert.equal(m.poster, "https://img.test/p/1.jpg");
  assert.equal(m.backdrop, "https://img.test/b/1.jpg");
  assert.deepEqual(m.ids, { tmdb: 603, imdb: "tt0133093" });
  const s = await details("s:2");
  assert.equal(s.title, "Dark");
  assert.equal(await details("x:1"), null);
  await assert.rejects(details("m:999"), (e) => e.code === "not_found");
});

test("episodes: seasons and episodes in order, with their refs", async () => {
  await setup();
  const r = await episodes("s:2");
  assert.equal(r.series.title, "Dark");
  assert.deepEqual(r.episodes.map((e) => [e.season, e.number, e.ref]), [[1, 1, "e:2:1:1"], [1, 2, "e:2:1:2"], [2, 1, "e:2:2:1"]]);
  assert.equal(r.episodes[0].title, "Episodio 1");
  await assert.rejects(episodes("m:1"), (e) => e.code === "not_found");
  await assert.rejects(episodes("s:999"), (e) => e.code === "not_found");
});

test("resolve a movie: the catalog URL and referer go to the resolver as they are; copies ordered; labelled alternatives", async () => {
  const { calls } = await setup();
  const r = await resolve("m:1");
  assert.deepEqual(calls[0], { alias: "resolver", call: "resolve", arg: { url: "https://mix.test/ccc", referer: null } });
  assert.equal(calls.length, 1);
  assert.equal(r.url, "https://cdn.test/ccc.m3u8");
  assert.equal(r.mime, "application/x-mpegURL");
  assert.deepEqual(r.alternatives.map((a) => a.label), ["Latino · Dood · 720p", "Castellano · Voe · 1080p", "Subtitulado · Voe · 1080p"]);
  assert.ok(r.alternatives.every((a) => /^c:/.test(a.ref)));
  // an alternative resolves exactly its own copy
  const again = await resolve(r.alternatives[0].ref);
  assert.deepEqual(calls[1].arg, { url: "https://dood.test/d/bbb", referer: "https://ref.test/" });
  assert.equal(again.url, "https://cdn.test/bbb.m3u8");
  const sub = await resolve(r.alternatives[2].ref);
  assert.equal(calls[2].arg.url, "https://voe.test/e/ddd");
  assert.equal(sub.url, "https://cdn.test/ddd.m3u8");
});

test("resolve a copy: dead -> not_found with copyGone; a transient failure -> unavailable", async () => {
  const dead = "https://dood.test/d/bbb", flaky = "https://voe.test/e/ddd";
  await setup({ answers: { [dead]: { streams: [], error: "dead" }, [flaky]: new Error("boom") } });
  const r = await resolve("m:1");
  await assert.rejects(resolve(r.alternatives[0].ref), (e) => e.code === "not_found" && e.userMessage === "Esta copia fue borrada del servidor. Elige otra.");
  await assert.rejects(resolve(r.alternatives[2].ref), (e) => e.code === "unavailable");
});

test("resolve: the preferred language (setting audio) goes first", async () => {
  const { calls } = await setup({ config: { audio: "E" } });
  const r = await resolve("m:1");
  assert.equal(calls[0].arg.url, "https://voe.test/e/aaa");
  assert.equal(r.alternatives[0].label, "Latino · Mix · 1080p");
});

test("resolve: among copies with no measured speed, the host famili saw play more often goes first (index `hosts`)", async () => {
  const unmeasured = { ...MATRIX, s: [[2, "ccc", "L8"], [1, "bbb", "L4"]] }; // mix 1080p and dood 720p, neither measured
  const titles = TITLES.map((t) => (t === MATRIX ? unmeasured : t));
  let { calls } = await setup({ titles });
  await resolve("m:1");
  assert.equal(calls[0].arg.url, "https://mix.test/ccc", "without scores the better quality goes first");
  ({ calls } = await setup({ titles, hosts: { "mix.test": 0.04, "dood.test": 0.9 } }));
  await resolve("m:1");
  assert.equal(calls[0].arg.url, "https://dood.test/d/bbb", "dood (0.9) before mix (0.04), though mix says 1080p");
});

test("resolve: a copy that fails leaves the next one; the one playing is not an alternative", async () => {
  const { calls } = await setup({ answers: { "https://mix.test/ccc": { streams: [], error: "dead" }, "https://dood.test/d/bbb": new Error("boom") } });
  const r = await resolve("m:1");
  assert.deepEqual(calls.map((c) => c.arg.url), ["https://mix.test/ccc", "https://dood.test/d/bbb", "https://voe.test/e/aaa"]);
  assert.equal(r.url, "https://cdn.test/aaa.m3u8");
  assert.deepEqual(r.alternatives.map((a) => a.label), ["Subtitulado · Voe · 1080p", "Latino · Mix · 1080p", "Latino · Dood · 720p"]); // every copy but the one playing; the ones that failed go last
});

test("resolve an episode", async () => {
  const { calls } = await setup();
  const r = await resolve("e:2:1:2");
  assert.equal(calls[0].arg.url, "https://voe.test/e/d12a");
  assert.deepEqual(r.alternatives.map((a) => a.label), ["Castellano · Dood · 1080p"]);
  assert.equal((await resolve(r.alternatives[0].ref)).url, "https://cdn.test/d12b.m3u8");
  await assert.rejects(resolve("e:2:9:9"), (e) => e.code === "not_found");
});

test("resolve without the resolver: unavailable with the install message", async () => {
  await setup({ resolver: false });
  await assert.rejects(resolve("m:1"), (e) => e.code === "unavailable" && /motor de reproducción/.test(e.userMessage));
});

test("resolve when every copy fails: says not_found with the noStreams text and does not read the index", async () => {
  const dead = { streams: [], error: "dead" };
  const { rel, calls } = await setup({ answers: { "https://mix.test/ccc": dead, "https://dood.test/d/bbb": dead, "https://voe.test/e/aaa": dead, "https://voe.test/e/ddd": dead } });
  await assert.rejects(resolve("m:1"), (e) => e.code === "not_found" && e.userMessage === "Este título no tiene una copia que cargue ahora.");
  assert.equal(calls.length, 4);
  assert.equal(rel.fetches["index-v3.json"], undefined, "the links come from the title's file now, not the index");
});

test("resolve an unknown title", async () => {
  await setup();
  await assert.rejects(resolve("m:999"), (e) => e.code === "not_found");
  await assert.rejects(resolve("zzz"), (e) => e.code === "not_found");
});

test("in English (kino.lang en-US) the texts and labels are English", async () => {
  await setup({ lang: "en-US", answers: { "https://mix.test/ccc": { streams: [], error: "dead" } } });
  const rows = await home();
  assert.equal(rows[0].title, "Movies added to MegaVideo");
  const r = await resolve("m:1");
  assert.deepEqual(r.alternatives.map((a) => a.label), ["Spanish (Spain) · Voe · 1080p", "Subtitled · Voe · 1080p", "Latin American Spanish · Mix · 1080p"]);
  await assert.rejects(resolve("m:999"), (e) => e.userMessage === "We could not find that title.");
});

test("resolve stops trying new copies when the time left cannot cover one, and does not read the index", async () => {
  const { rel } = await setup();
  const real = Date.now;
  let clock = real();
  Date.now = () => clock;
  const urls = [];
  globalThis.kino = { ...globalThis.kino, plugins: { call: async (a, c, arg) => { urls.push(arg.url); clock += 6000; throw Object.assign(new Error("slow"), { code: "timeout" }); } } };
  try {
    await assert.rejects(resolve("m:1"), (e) => e.code === "not_found" && e.userMessage === "Este título no tiene una copia que cargue ahora.");
  } finally { Date.now = real; }
  assert.equal(urls.length, 2);
  assert.equal(rel.fetches["index-v3.json"], undefined);
});

test("resolver missing is recognised by its message when the runtime seals the error", async () => {
  await setup({ resolver: false });
  const realError = globalThis.kino.error;
  globalThis.kino = { ...globalThis.kino, error: (...a) => Object.freeze(realError(...a)) };
  await assert.rejects(resolve("m:1"), (e) => e.code === "unavailable" && /motor de reproducción/.test(e.userMessage));
});

// ---- final fix wave ----

test("resolve: the title file is read again with a 4 s limit while there is time; after ~16 s that read does not start (resolve stays inside 20 s)", async () => {
  const { rel } = await setup();
  await ensureTitle("1", { key }); // opened before: its file is stored and current
  const real = Date.now;
  let clock = real() + 11 * 60000; // a title's file is not asked again inside 10 minutes
  Date.now = () => clock;
  const asked = [];
  const k = globalThis.kino;
  globalThis.kino = { ...k, fetch: (u, o) => { if (String(u).startsWith("https://router.xkplugins.site/")) asked.push(o && o.timeoutMs); return k.fetch(u, o); },
    plugins: { call: async () => { clock += 9000; throw Object.assign(new Error("slow"), { code: "timeout" }); } } };
  try {
    await assert.rejects(resolve("m:1"), (e) => e.code === "not_found" && e.userMessage === "Este título no tiene una copia que cargue ahora.");
  } finally { Date.now = real; }
  assert.deepEqual(asked, [], "18 s gone: no forced read");
  globalThis.kino = { ...globalThis.kino, plugins: { call: async () => { throw Object.assign(new Error("dead"), { code: "x" }); } } };
  Date.now = () => real() + 11 * 60000;
  try { await assert.rejects(resolve("m:1"), (e) => e.code === "not_found"); } finally { Date.now = real; }
  assert.deepEqual(asked, [4000], "the forced read, with 4 s");
  assert.equal(rel.fetches["index-v3.json"], undefined);
  assert.equal(k.storage.get("refreshDue"), null, "resolve no longer marks the index due");
});

test("resolve: an episode or title with no server says noStreams, and the index is not read (not \"No encontramos\")", async () => {
  const { rel } = await setup();
  await assert.rejects(resolve("e:2:9:9"), (e) => e.code === "not_found" && e.userMessage === "Este título no tiene una copia que cargue ahora.");
  assert.equal(rel.fetches["index-v3.json"], undefined);
  await assert.rejects(resolve("m:999"), (e) => e.userMessage === "No encontramos ese título.");
});

test("labels: an unknown language, no quality, and a host under a second-level domain", async () => {
  const pre = [...PRE, ["https://www.streamz.co.uk/e/", "www.streamz.co.uk", null], ["https://up.fast.com.br/", "up.fast.com.br", null]];
  const titles = [{ i: "90", k: "m", tm: 900090, t: "Sin idioma", y: 2001, g: [15], s: [[3, "x1", "?8"], [4, "x2", "L0"], [0, "x3", "L2"]] }];
  await setup({ pre, titles });
  const r = await resolve("m:90");
  assert.equal(r.url, "https://cdn.test/x3.m3u8");
  assert.deepEqual(r.alternatives.map((a) => a.label), ["Latino · Fast", "Desconocido · Streamz · 1080p"]);
  await setup({ pre, titles, lang: "en-US" });
  assert.deepEqual((await resolve("m:90")).alternatives.map((a) => a.label), ["Latin American Spanish · Fast", "Unknown · Streamz · 1080p"]);
});

test("browse a genre per tab: browse:genre:m:<name> only movies, browse:genre:s:<name> only series, paged", async () => {
  await setup();
  const enc = encodeURIComponent;
  assert.deepEqual(refs((await browse("browse:genre:s:" + enc("Acción"), null)).items), ["s:28"]);
  assert.deepEqual(refs((await browse("browse:genre:m:" + enc("Acción"), null)).items), ["m:1"]);
  const p1 = await browse("browse:genre:m:Drama", null);
  assert.equal(p1.items.length, 20);
  assert.ok(p1.items.every((i) => i.kind === "movie"));
  assert.ok(p1.next);
  const p2 = await browse("browse:genre:m:Drama", p1.next);
  assert.deepEqual(refs(p2.items), ["m:7", "m:6", "m:5", "m:4", "m:3"]);
  assert.equal(p2.next, undefined);
  assert.deepEqual(refs((await browse("browse:genre:s:Drama", null)).items), ["s:2"]);
});

test("a movie with more than 500 server blocks and a series with more than 500 episodes (key pages) play", async () => {
  const many = { i: "95", k: "m", tm: 900095, t: "Muchas copias", y: 2001, g: [15], s: Array.from({ length: 2100 }, (_, n) => [0, "z".repeat(1000) + n, "L8"]) };
  const eps = Array.from({ length: 1200 }, (_, n) => [1 + Math.floor(n / 100), 1 + (n % 100), [[0, `ep${n}`, "L8"]]]);
  const long = { i: "96", k: "s", tm: 900096, t: "Serie larga", y: 2001, g: [15], e: eps };
  await setup({ titles: [many, long] });
  const t95 = (await globalThis.kino.catalog.get(["t:95"]))[0].data;
  assert.ok(t95.vb > 500, "blocks: " + t95.vb);
  const r = await resolve("m:95");
  assert.equal(r.alternatives.length, 2099);
  const t96 = (await globalThis.kino.catalog.get(["t:96"]))[0].data;
  assert.ok(t96.n > 0, "the keys are in key pages");
  const list = await episodes("s:96");
  assert.equal(list.episodes.length, 1200);
  assert.equal((await resolve("e:96:12:100")).url, "https://cdn.test/ep1199.m3u8");
});

test("zapptv: plays direct without the resolver, other qualities as alternatives", async () => {
  const { calls } = await setup({ resolver: false, titles: [ZAPP], pre: [["https://gb.aiphotoalbum1.com/", "zapptv", null]] });
  const r = await resolve("m:90");
  assert.equal(calls.length, 0);
  assert.equal(r.url, "https://gb.aiphotoalbum1.com/movie/3b5d1c50/1080p/index.m3u8");
  assert.equal(r.mime, "application/vnd.apple.mpegurl");
  assert.equal(r.label, "Latino · MegaVideo · 1080p", "the copy that plays is named (and ZappTV's copies read MegaVideo)");
  assert.deepEqual(r.alternatives.map((a) => a.label), ["Latino · MegaVideo · 720p"]);
  const alt = await resolve(r.alternatives[0].ref);
  assert.equal(alt.url, "https://gb.aiphotoalbum1.com/movie/3b5d1c50/720p/index.m3u8");
  assert.equal(r.subtitles, undefined, "a Latino copy gets no added subtitles");
});

test("zapptv: a Subtitulado copy carries its Spanish subtitles from the CDN", async () => {
  const SUB = { ...ZAPP, i: "91", s: [[0, "movie/a4e90659/1080p/index.m3u8", "S8"]] };
  await setup({ resolver: false, titles: [SUB], pre: [["https://gb.aiphotoalbum1.com/", "zapptv", null]] });
  const r = await resolve("m:91");
  assert.equal(r.label, "Subtitulado · MegaVideo · 1080p");
  assert.deepEqual(r.subtitles.map((s) => [s.lang, s.url]), [["es", "https://gb.aiphotoalbum1.com/movie/a4e90659/subtitles/Spanish.vtt?v=1"]]);
});
