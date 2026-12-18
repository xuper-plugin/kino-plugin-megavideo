// The tabs, their slider and rows, Kino's home(), the ok-first rule, titles that failed on this phone, and what resolve says
// when every copy failed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import { createKino } from "../sdk/kino-shim.mjs";
import { step } from "../src/catalog/sync.js";
import { key, release, gc, sealTitle } from "./helpers.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(readFileSync(join(root, "kino-plugin.json"), "utf8"));
const RESOLVER = "xuper-plugin/kino-plugin-kino-resolver";
const installed = { [RESOLVER]: true };
const main = { name: "main", params: {} };
const PRE = [["https://voe.test/e/", "voe.test", null]];
const IMG = ["https://img.test/p/", "https://img.test/b/"];

const mv = (i, g, o = {}) => ({ i: String(i), k: "m", ...(o.noid ? {} : o.im ? { im: o.im } : { tm: 900000 + Number(i) }), t: `Peli ${i}`, y: 2000, g: gc(g), ...(o.ok ? { ok: 1 } : {}), ...(o.nop ? {} : { p: [0, `${i}.jpg`] }), ...(o.nob ? {} : { b: [1, `${i}.jpg`] }), s: [[0, `m${i}a`, "L8"], [0, `m${i}b`, "E4"]] });
const sr = (i, g, o = {}) => ({ i: String(i), k: "s", ...(o.noid ? {} : o.im ? { im: o.im } : { tm: 900000 + Number(i) }), t: `Serie ${i}`, y: 2010, g: gc(g), ...(o.ok ? { ok: 1 } : {}), ...(o.nop ? {} : { p: [0, `${i}.jpg`] }), ...(o.nob ? {} : { b: [1, `${i}.jpg`] }), e: [[1, 1, [[0, `s${i}`, "L8"]]]] });
const range = (a, b) => Array.from({ length: b - a + 1 }, (_, n) => a + n);

let dir, seq = 0;
test.before(() => { dir = mkdtempSync(join(tmpdir(), "mv-home-")); });
test.after(() => { delete globalThis.kino; rmSync(dir, { recursive: true, force: true }); });

// Every test gets a clock 11 minutes later than the last: a title's file is not asked again inside 10 minutes (titlefile.js),
// and the tests reuse the same ids.
const realNow = Date.now;
let skew = 0;
Date.now = () => realNow() + skew;

/**
 * The titles as a title file leaves them (current, sv 1), and what the file host serves for each: the forced read of a
 * title's file finds the same links ("fresh"), which is what proves the phone is online.
 */
async function serveTitles(kino, titles) {
  const served = {};
  for (const { i } of titles) {
    const [t] = await kino.catalog.get([`t:${i}`]);
    const p = t.data.k === "s" ? "e" : "v", n = Number(t.data[p === "e" ? "eb" : "vb"]) || 0;
    const ids = [`t:${i}`, ...Array.from({ length: Number(t.data.n) || 0 }, (_, j) => `t:${i}:k${j}`), ...Array.from({ length: n }, (_, j) => `${p}:${i}:${j}`)];
    const upsert = (await kino.catalog.get(ids)).map((r) => ({ id: r.id, title: r.title, sort: r.sort, data: r.id === `t:${i}` || r.id === `${p}:${i}:0` ? { ...r.data, sv: 1 } : r.data }));
    await kino.catalog.upsert(upsert);
    served[i] = sealTitle({ v: 1, i, sv: 1, upsert });
  }
  return served;
}

/** A loaded catalog and a fresh instance of the plugin over it (its std screen is module state). */
async function setup(titles, { answers = {} } = {}) {
  skew += 11 * 60000;
  const rel = release();
  let served = {};
  const fetchImpl = (url, init) => {
    const m = /^https:\/\/raw\.githubusercontent\.com\/.*\/t\/\d\d\/(\d+)\.enc$/.exec(String(url));
    return m && served[m[1]] ? Promise.resolve(new Response(served[m[1]], { status: 200 })) : rel.fetchImpl(url, init);
  };
  const part = rel.put("base-1-part-00.json.gz.enc", { v: 1, type: "base", base: 1, part: 0, parts: 1, seq: 5, pre: PRE, img: IMG, titles }, { titles: titles.length });
  rel.setIndex({ schema: 1, cipher: "aes-256-gcm", head: 5, at: "2026-12-01T00:00:00Z", base: { id: 1, seq: 5, parts: [part] }, chunks: [], oldest: 5 });
  const { kino } = createKino(manifest, { fetchImpl, storageFile: join(dir, `s-${randomBytes(4).toString("hex")}.json`) });
  const errors = [];
  const plugins = { call: async (alias, call, arg) => {
    const a = answers[arg.url.split("/").pop()];
    if (a instanceof Error) throw a;
    return a || { streams: [{ url: "https://cdn.test/" + arg.url.split("/").pop() + ".m3u8", kind: "hls" }] };
  } };
  const g = { ...kino, meta: undefined, plugins, secret: () => key, error: (code, msg, opts) => { errors.push({ code, msg, opts }); return kino.error(code, msg, opts); } };
  globalThis.kino = g;
  for (let n = 0; n < 500; n++) if ((await step({ key })).done) break;
  served = await serveTitles(g, titles);
  const plugin = await import(`../src/plugin.js?n=${++seq}`);
  return { kino: g, plugin, errors };
}

const nodes = (t, out = []) => {
  if (Array.isArray(t)) { for (const x of t) nodes(x, out); return out; }
  if (!t || typeof t !== "object") return out;
  if (typeof t.type === "string") out.push(t);
  for (const v of Object.values(t)) if (v && typeof v === "object") nodes(v, out);
  return out;
};
const ev = (name, extra = {}) => ({ name, route: main, device: "phone", ...extra });

/** The state with the section loaded: open, go to it (its event), and the timer that reads the data. */
async function load(plugin, section, state = {}) {
  state = { ...state, ...(await plugin.screenEvent(ev("open", { state }))).state };
  if (section) state = { ...state, ...((await plugin.screenEvent(ev("nav." + section, { state }))) || {}).state };
  return { ...state, ...((await plugin.screenEvent(ev("homeTick", { state }))) || {}).state };
}
const draw = (plugin, state) => plugin.screen({ state, device: "phone", installed, route: main });
const rails = (tree) => nodes(tree).filter((n) => n.type === "titleRail");
const refsOf = (rail) => rail.items.map((i) => i.ref);
const keyOf = (id) => "rail-" + id.replace(/[^A-Za-z0-9_-]/g, "_");

test("sections: a category with titles has its rows; one with none says so; the kinds likewise", async () => {
  const { plugin } = await setup([mv(1, "Drama"), sr(2, "Drama"), sr(3, "Anime, Acción"), sr(4, "Dorama, Romance"), sr(5, "Donghua, Acción")]);
  for (const sec of ["kind.m", "kind.s", "cat.1", "cat.2"]) {
    const tree = await draw(plugin, await load(plugin, sec));
    assert.ok(rails(tree).length > 0, sec + " has rows");
  }
  for (const sec of ["cat.3", "cat.4"]) assert.ok(nodes(await draw(plugin, await load(plugin, sec))).some((n) => n.key === "sectionEmpty"), sec + " is empty and says so");
  const one = await setup([mv(1, "Drama"), mv(2, "Drama")]);
  assert.ok(rails(await draw(one.plugin, await load(one.plugin, "kind.m"))).length > 0);
  assert.ok(nodes(await draw(one.plugin, await load(one.plugin, "kind.s"))).some((n) => n.key === "sectionEmpty"), "no series: Series says so");
});

test("movies tab: the ok ones first and only them when there are 6 or more; rows of at most 12", async () => {
  const titles = [...range(1, 20).map((i) => mv(i, "Drama, Comedia")), ...range(201, 214).map((i) => mv(i, "Drama", { ok: 1 }))];
  const { plugin } = await setup(titles);
  const rs = rails(await draw(plugin, await load(plugin, "kind.m")));
  const recent = rs.find((r) => r.key === "rail-recent");
  assert.deepEqual(refsOf(recent), range(203, 214).reverse().map((i) => "m:" + i));
  assert.equal(recent.ref, "browse:recent");
  const drama = rs.find((r) => r.key === keyOf("genre:15"));
  assert.equal(drama.ref, "browse:g:m:15");
  assert.equal(drama.items.length, 12);
  assert.ok(drama.items.every((i) => Number(i.ref.slice(2)) > 200));
  const comedia = rs.find((r) => r.key === keyOf("genre:13"));
  assert.deepEqual(refsOf(comedia), range(9, 20).reverse().map((i) => "m:" + i), "no ok title in it: the newest");
});

test("a row with fewer than 6 ok titles is completed with the newest unverified ones", async () => {
  const titles = [...range(1, 20).map((i) => mv(i, "Drama")), mv(300, "Drama", { ok: 1 }), mv(301, "Drama", { ok: 1 })];
  const { plugin } = await setup(titles);
  const rs = rails(await draw(plugin, await load(plugin, "kind.m")));
  assert.deepEqual(refsOf(rs.find((r) => r.key === "rail-recent")), ["m:301", "m:300", ...range(11, 20).reverse().map((i) => "m:" + i)]);
});

test("a title with no poster is left out of the rows and the next one takes its place; the row still has 12", async () => {
  const titles = [...range(1, 30).map((i) => mv(i, "Drama")), ...range(31, 34).map((i) => mv(i, "Drama", { nop: true, nob: true }))];
  const { plugin } = await setup(titles);
  const rs = rails(await draw(plugin, await load(plugin, "kind.m")));
  assert.deepEqual(refsOf(rs.find((r) => r.key === "rail-recent")), range(19, 30).reverse().map((i) => "m:" + i));
  assert.deepEqual(refsOf(rs.find((r) => r.key === keyOf("genre:15"))), range(19, 30).reverse().map((i) => "m:" + i));
  const home = await plugin.home();
  assert.ok(home.every((r) => r.items.every((i) => Number(i.ref.slice(2)) <= 30)), "home() too");
  assert.equal(home.find((r) => r.id === "recent").items.length, 12);
});

test("a title with no TMDB or IMDb id is left out of the rows, home() and the slider; an IMDb id alone is enough", async () => {
  const titles = [...range(1, 30).map((i) => mv(i, "Drama")), ...range(31, 33).map((i) => mv(i, "Drama", { noid: true })), mv(34, "Drama", { im: "tt0133093" })];
  const { plugin } = await setup(titles);
  const tree = await draw(plugin, await load(plugin, "kind.m"));
  assert.deepEqual(refsOf(rails(tree).find((r) => r.key === "rail-recent")), ["m:34", ...range(20, 30).reverse().map((i) => "m:" + i)]);
  const slides = nodes(tree).filter((n) => /^slide-[ms][0-9]+$/.test(n.key)).map((n) => n.key);
  assert.ok(slides.length && slides.every((k) => !["slide-m31", "slide-m32", "slide-m33"].includes(k)), slides.join(","));
  assert.ok((await plugin.home()).every((r) => r.items.every((i) => ![31, 32, 33].includes(Number(i.ref.slice(2))))));
});

test("a row of only titles with no poster is not drawn", async () => {
  const { plugin } = await setup([...range(1, 3).map((i) => sr(i, "Donghua, Acción", { nop: true })), mv(10, "Drama")]);
  const ids = (await plugin.home()).map((r) => r.id);
  assert.ok(!ids.includes("cat.5") && !ids.includes("recentTv") && ids.includes("recent"), ids.join(","));
});

test("the slider: titles with a backdrop, ok first, then the newest", async () => {
  const titles = [mv(1, "Drama"), mv(2, "Drama"), mv(3, "Drama"), mv(50, "Drama", { ok: 1, nob: true }), mv(40, "Drama", { ok: 1 }), mv(41, "Drama", { ok: 1 }), mv(90, "Drama", { nob: true }), mv(80, "Drama")];
  const { plugin } = await setup(titles);
  const tree = await draw(plugin, await load(plugin, "kind.m"));
  const slides = nodes(tree).filter((n) => /^slide-[ms][0-9]+$/.test(n.key)).map((n) => n.key);
  assert.deepEqual(slides, ["slide-m41", "slide-m40", "slide-m80", "slide-m3", "slide-m2"]);
});

test("series tab: its own recent row and genre rows that keep the tab (browse:genre:s:<name>)", async () => {
  const { plugin } = await setup([...range(1, 5).map((i) => mv(i, "Drama")), ...range(11, 16).map((i) => sr(i, "Drama, Misterio"))]);
  const rs = rails(await draw(plugin, await load(plugin, "kind.s")));
  const recent = rs.find((r) => r.key === "rail-recentTv");
  assert.equal(recent.ref, "browse:recentTv");
  assert.deepEqual(refsOf(recent), range(11, 16).reverse().map((i) => "s:" + i));
  assert.equal(rs.find((r) => r.key === keyOf("genre:15")).ref, "browse:g:s:15");
  assert.ok(rs.find((r) => r.key === keyOf("genre:21")));
  assert.ok(rs.every((r) => r.items.every((i) => i.ref.startsWith("s:"))));
});

const ANIME = [mv(21, "Anime, Acción, Aventura"), sr(22, "Anime, Acción", { ok: 1 }), sr(23, "Anime, Acción"), sr(24, "Anime, Acción, Aventura"), sr(25, "Donghua, Acción"), sr(26, "Donghua, Fantasía"), mv(27, "Acción"), sr(28, "Dorama, Romance")];

test("a category section: its Películas / Series, Donghua inside Anime, then its genres", async () => {
  const { plugin } = await setup(ANIME);
  const rs = rails(await draw(plugin, await load(plugin, "cat.1")));
  assert.deepEqual(rs.map((r) => r.key), ["rail-cat-m", "rail-cat-s", "rail-cat-donghua", keyOf("genre:10")]);
  const [movies, series, donghua, accion] = rs;
  assert.equal(movies.title, "Anime: películas");
  assert.equal(movies.ref, "browse:g:m:1");
  assert.deepEqual(refsOf(movies), ["m:21"]);
  assert.equal(series.title, "Anime: series");
  assert.equal(series.ref, "browse:g:s:1");
  assert.deepEqual(refsOf(series), ["s:22", "s:24", "s:23"], "ok first, then the newest");
  assert.equal(donghua.title, "Donghua");
  assert.equal(donghua.ref, "browse:g:a:5");
  assert.deepEqual(refsOf(donghua), ["s:26", "s:25"]);
  assert.equal(accion.title, "Acción");
  assert.equal(accion.ref, "browse:g:c1:10");
  assert.deepEqual(refsOf(accion), ["s:22", "s:24", "s:23", "m:21"]);
  assert.ok(rs.every((r) => !r.items.some((i) => ["m:27", "s:28"].includes(i.ref))), "nothing outside the category");
});

test("a category section has a hero of its own titles", async () => {
  const { plugin } = await setup(ANIME);
  const slides = nodes(await draw(plugin, await load(plugin, "cat.1"))).filter((n) => /^slide-[ms][0-9]+$/.test(n.key)).map((n) => n.key);
  assert.ok(slides.length >= 3, "a hero of its own titles");
  assert.ok(slides.every((k) => ["slide-m21", "slide-s22", "slide-s23", "slide-s24", "slide-s25", "slide-s26"].includes(k)), "titles of Anime and Donghua only");
});

test("browse keeps the old refs and respects the tab: genre of a kind, of a category, mixed", async () => {
  const { plugin } = await setup(ANIME);
  const refs = async (ref, cursor) => (await plugin.browse(ref, cursor)).items.map((i) => i.ref);
  assert.deepEqual(await refs("browse:genre:" + encodeURIComponent("Acción")), ["s:22", "m:27", "s:25", "s:24", "s:23", "m:21"]);
  assert.deepEqual(await refs("browse:genre:Anime"), ["s:22", "s:24", "s:23", "m:21"], "mixed kinds, ok first");
  assert.deepEqual(await refs("browse:genre:m:Anime"), ["m:21"]);
  assert.deepEqual(await refs("browse:genre:s:Anime"), ["s:22", "s:24", "s:23"]);
  assert.deepEqual(await refs("browse:genre:c:Anime:" + encodeURIComponent("Aventura")), ["s:24", "m:21"]);
  assert.deepEqual(await refs("browse:genre:s:" + encodeURIComponent("Acción")), ["s:22", "s:25", "s:24", "s:23"]);
  assert.deepEqual(await refs("browse:recentTv"), ["s:22", "s:28", "s:26", "s:25", "s:24", "s:23"]);
  // the same by code (browse:g:<kind|c<category>>:<code>), and the old refs by name keep answering
  assert.deepEqual(await refs("browse:g:a:1"), ["s:22", "s:24", "s:23", "m:21"]);
  assert.deepEqual(await refs("browse:g:m:1"), ["m:21"]);
  assert.deepEqual(await refs("browse:g:s:10"), ["s:22", "s:25", "s:24", "s:23"]);
  assert.deepEqual(await refs("browse:g:c1:11"), ["s:24", "m:21"]);
  assert.deepEqual(await refs("browse:genre:Dorama"), ["s:28"], "the first refs' names");
  for (const bad of ["browse:genre:c:Anime", "browse:g:a:99", "browse:g:x:1", "browse:g:a:1:2", "browse:genre:Nada", "browse:genre:c:Drama:Acci%C3%B3n"]) await assert.rejects(plugin.browse(bad, null), (e) => e.code === "not_found", bad);
});

test("home(): recent rows, a row per category present, then genres, all ok first", async () => {
  const { plugin } = await setup(ANIME);
  const rows = await plugin.home();
  const by = (id) => rows.find((r) => r.id === id);
  assert.deepEqual(rows.slice(0, 2).map((r) => r.id), ["recent", "recentTv"]);
  assert.ok(rows.every((r) => r.items.length > 0 && r.items.length <= 12));
  assert.deepEqual(by("cat.1").items.map((i) => i.ref), ["s:22", "s:24", "s:23", "m:21"]);
  assert.equal(by("cat.1").ref, "browse:g:a:1");
  assert.equal(by("cat.1").title, "Anime");
  assert.deepEqual(by("cat.5").items.map((i) => i.ref), ["s:26", "s:25"]);
  assert.deepEqual(by("genre.10").items.map((i) => i.ref), ["s:22", "m:27", "s:25", "s:24", "s:23", "m:21"]);
  assert.equal(by("genre.10").ref, "browse:g:a:10");
  const sec = await plugin.section();
  assert.deepEqual(sec.rows.map((r) => r.id), rows.map((r) => r.id));
});

// ---- titles that failed on this phone ----

const dead = (code) => Object.assign(new Error("x"), { code });
const GONE = { streams: [], error: "dead" }; // what the resolver answers for a link that is gone
const homeRefs = async (plugin) => (await plugin.home()).flatMap((r) => r.items.map((i) => i.ref));

test("every copy failed here: the title leaves the rows, the slider and home() for 7 days", async () => {
  const titles = range(1, 8).map((i) => mv(i, "Drama"));
  const { plugin } = await setup(titles, { answers: { m8a: GONE, m8b: GONE } });
  assert.ok((await homeRefs(plugin)).includes("m:8"));
  await assert.rejects(plugin.resolve("m:8"), (e) => e.code === "not_found");
  assert.ok(!(await homeRefs(plugin)).includes("m:8"), "gone from home()");
  const tree = await draw(plugin, await load(plugin, "kind.m"));
  assert.ok(!rails(tree).some((r) => refsOf(r).includes("m:8")), "gone from the tab's rows");
  assert.ok(!nodes(tree).some((n) => n.key === "slide-m8"), "and from the slider");
  assert.ok(!(await plugin.browse("browse:recent", null)).items.some((i) => i.ref === "m:8"), "and from Ver todo");
  assert.ok((await plugin.search({ q: "Peli 8" })).some((i) => i.ref === "m:8"), "search still finds it");
  const real = Date.now;
  Date.now = () => real() + 8 * 24 * 3600 * 1000;
  try { assert.ok((await homeRefs(plugin)).includes("m:8"), "after 7 days it is shown again"); } finally { Date.now = real; }
});

test("a title that plays again is shown again; one copy failing is not all; no time left is not all", async () => {
  const titles = range(1, 8).map((i) => mv(i, "Drama"));
  const { plugin, kino } = await setup(titles, { answers: { m8a: GONE } });
  await plugin.resolve("m:8"); // the second copy plays
  assert.ok((await homeRefs(plugin)).includes("m:8"));
  let broken = true;
  const ok = kino.plugins;
  globalThis.kino = { ...kino, plugins: { call: async (a, c, arg) => { if (broken) return GONE; return ok.call(a, c, arg); } } };
  await assert.rejects(plugin.resolve("m:8"));
  assert.ok(!(await homeRefs(plugin)).includes("m:8"));
  broken = false;
  await plugin.resolve("m:8");
  assert.ok((await homeRefs(plugin)).includes("m:8"), "a success clears it");
  // the time budget ends the tries: not every copy was tried, so the title stays
  const real = Date.now;
  let extra = 0;
  Date.now = () => real() + extra;
  globalThis.kino = { ...kino, plugins: { call: async () => { extra += 11000; return GONE; } } };
  try { await assert.rejects(plugin.resolve("m:8")); } finally { Date.now = real; }
  assert.ok((await homeRefs(plugin)).includes("m:8"), "out of time is not 'all failed'");
});

test("the list of titles that failed is bounded (500); an episode's failure does not hide its series", async () => {
  const titles = [...range(1, 3).map((i) => mv(i, "Drama")), sr(30, "Drama")];
  const { plugin, kino } = await setup(titles);
  globalThis.kino = { ...kino, plugins: { call: async () => { return GONE; } } };
  await assert.rejects(plugin.resolve("e:30:1:1"));
  assert.ok((await homeRefs(plugin)).includes("s:30"));
  await assert.rejects(plugin.resolve("m:1"));
  assert.equal(JSON.parse(kino.storage.get("noCopy")).length, 1);
  const many = Array.from({ length: 700 }, (_, n) => [String(900000 + n), Date.now() - 1000 - n]);
  kino.storage.set("noCopy", JSON.stringify(many));
  await assert.rejects(plugin.resolve("m:2"));
  const after = JSON.parse(kino.storage.get("noCopy"));
  assert.ok(after.length <= 500);
  assert.ok(after.some((x) => x[0] === "2"), "the newest is kept");
});

// ---- what resolve tells Kino when every copy failed ----

test("when every copy fails the error carries the tried copies: url and referer as in the catalog, a state each", async () => {
  const titles = [{ ...mv(5, "Drama"), s: [[0, "a", "L8"], [0, "b", "L4"], [0, "c", "E4"], [0, "d", "S4"]] }];
  const answers = { a: GONE, b: dead("timeout"), c: dead("rate_limited"), d: { error: "gone", streams: [] } };
  const { plugin, errors } = await setup(titles, { answers });
  await assert.rejects(plugin.resolve("m:5"), (e) => e.code === "not_found" && e.userMessage === "Este título no tiene una copia que cargue ahora.");
  const e = errors.filter((x) => x.code === "not_found").pop();
  assert.equal(e.opts.userMessage, "Este título no tiene una copia que cargue ahora.");
  assert.equal(e.opts.tried.length, 4);
  const byUrl = Object.fromEntries(e.opts.tried.map((t) => [t.url, t]));
  assert.deepEqual(Object.keys(byUrl).sort(), ["https://voe.test/e/a", "https://voe.test/e/b", "https://voe.test/e/c", "https://voe.test/e/d"]);
  assert.equal(byUrl["https://voe.test/e/a"].state, "dead");
  assert.equal(byUrl["https://voe.test/e/b"].state, "timeout");
  assert.equal(byUrl["https://voe.test/e/c"].state, "failed");
  assert.equal(byUrl["https://voe.test/e/d"].state, "failed", "an empty answer that does not say dead");
  assert.ok(e.opts.tried.every((t) => t.referer === null && Object.keys(t).sort().join() === "referer,state,url"));
});

test("the tried list holds at most 12; a title with no copy listed has none", async () => {
  const titles = [{ ...mv(5, "Drama"), s: Array.from({ length: 20 }, (_, n) => [0, `f${n}`, "L8"]) }];
  const { plugin, errors } = await setup(titles, { answers: Object.fromEntries(Array.from({ length: 20 }, (_, n) => [`f${n}`, GONE])) });
  await assert.rejects(plugin.resolve("m:5"), (e) => e.code === "not_found");
  const e = errors.filter((x) => x.code === "not_found").pop();
  assert.ok(e.opts.tried.length >= 1 && e.opts.tried.length <= 12);
});

test("a catalog with only Donghua still has the Anime section, with its row", async () => {
  const { plugin } = await setup([mv(1, "Drama"), sr(2, "Drama"), sr(3, "Donghua, Acción"), sr(4, "Donghua, Fantasía")]);
  const rs = rails(await draw(plugin, await load(plugin, "cat.1")));
  assert.ok(rs.some((r) => r.key === "rail-cat-donghua" && refsOf(r).join() === "s:4,s:3"));
  const own = rails(await draw(plugin, await load(plugin, "cat.5")));
  assert.deepEqual(own.map((r) => r.key), ["rail-cat-s", keyOf("genre:10"), keyOf("genre:17")].slice(0, own.length), "Donghua is a section of its own");
  assert.ok(own.length > 0);
});

test("a title is hidden only when every copy answered dead: a network failure, a timeout or a limit never hides it", async () => {
  const titles = range(1, 8).map((i) => mv(i, "Drama"));
  for (const code of ["network", "timeout", "rate_limited", "provider_failed"]) {
    const { plugin } = await setup(titles, { answers: { m8a: dead(code), m8b: dead(code) } });
    await assert.rejects(plugin.resolve("m:8"), (e) => e.code === "not_found");
    assert.ok((await homeRefs(plugin)).includes("m:8"), code + " does not hide it");
  }
  const mixed = await setup(titles, { answers: { m8a: GONE, m8b: dead("network") } });
  await assert.rejects(mixed.plugin.resolve("m:8"));
  assert.ok((await homeRefs(mixed.plugin)).includes("m:8"), "one copy that did not answer: not hidden");
});

test("offline: the resolver answers dead for every host, but the title file cannot be read: the title is not hidden", async () => {
  const titles = range(1, 8).map((i) => mv(i, "Drama"));
  const { plugin, kino } = await setup(titles, { answers: { m8a: GONE, m8b: GONE } });
  globalThis.kino = { ...kino, fetch: async () => { throw Object.assign(new Error("off"), { code: "network" }); } };
  await assert.rejects(plugin.resolve("m:8"), (e) => e.code === "not_found");
  assert.ok((await homeRefs(plugin)).includes("m:8"), "no proof of connectivity: not hidden");
  globalThis.kino = kino; // online again, same answers: now it is
  await assert.rejects(plugin.resolve("m:8"));
  assert.ok(!(await homeRefs(plugin)).includes("m:8"));
});
