// The curated Home rows (plan part H): index.home -> kino.storage -> the first rows of home() and the movies / series tabs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import { createKino } from "../sdk/kino-shim.mjs";
import { step, ensureFresh, status } from "../src/catalog/sync.js";
import { cleanHome, cleanLogos } from "../src/catalog/lists.js";
import { resetHome, loadHome, homeStale } from "../src/data/home.js";
import { sectionData } from "../src/ui/section.js";
import { key, release } from "./helpers.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(readFileSync(join(root, "kino-plugin.json"), "utf8"));
const RESOLVER = "xuper-plugin/kino-plugin-kino-resolver";
const installed = { [RESOLVER]: true };
const main = { name: "main", params: {} };
const PRE = [["https://voe.test/e/", "voe.test", null]];
const IMG = ["https://img.test/p/"];
const mv = (i) => ({ i: String(i), k: "m", tm: 900000 + Number(i), t: `Peli ${i}`, y: 2000, g: [15], p: [0, `${i}.jpg`], s: [[0, `m${i}a`, "L8"], [0, `m${i}b`, "E4"]] });
const sr = (i) => ({ i: String(i), k: "s", tm: 900000 + Number(i), t: `Serie ${i}`, y: 2010, g: [15], p: [0, `${i}.jpg`], e: [[1, 1, [[0, `s${i}`, "L8"]]]] });
const range = (a, b) => Array.from({ length: b - a + 1 }, (_, n) => a + n);
const TITLES = [...range(1, 12).map(mv), ...range(21, 30).map(sr)];

let dir, seq = 0;
test.before(() => { dir = mkdtempSync(join(tmpdir(), "mv-homefile-")); });
test.after(() => { delete globalThis.kino; rmSync(dir, { recursive: true, force: true }); });

/** A catalog with TITLES, an index naming a curated-rows file (`home`: its doc, or null for none), and a plugin over it. */
async function setup(home, titles = TITLES) {
  const rel = release();
  const part = rel.put("base-1-part-00.json.gz.enc", { v: 1, type: "base", base: 1, part: 0, parts: 1, seq: 5, pre: PRE, img: IMG, titles }, { titles: titles.length });
  const publish = (doc, extra = {}) => { const f = doc ? rel.put("home.json.gz.enc", doc, { at: "2026-12-01T00:00:00Z", ...extra }) : null; rel.setIndex({ schema: 1, cipher: "aes-256-gcm", head: 5, at: "2026-12-01T00:00:00Z", base: { id: 1, seq: 5, parts: [part] }, chunks: [], oldest: 5, ...(f ? { home: f } : {}) }); };
  publish(home);
  const { kino } = createKino(manifest, { fetchImpl: rel.fetchImpl, storageFile: join(dir, `s-${randomBytes(4).toString("hex")}.json`) });
  globalThis.kino = { ...kino, secret: () => key };
  for (let n = 0; n < 100; n++) if ((await step({ key })).done) break;
  const plugin = await import(`../src/plugin.js?h=${++seq}`);
  return { rel, kino: globalThis.kino, plugin, publish };
}
const stored = (kino) => JSON.parse(kino.storage.get("home") || "null");
const doc = (rows, at = 1) => ({ v: 1, at, rows });
const nodes = (t, out = []) => { if (Array.isArray(t)) { for (const x of t) nodes(x, out); return out; } if (!t || typeof t !== "object") return out; if (typeof t.type === "string") out.push(t); for (const v of Object.values(t)) if (v && typeof v === "object") nodes(v, out); return out; };
const ev = (name, state) => ({ name, state, route: main, device: "phone" });
/** The Cine home data (what the sections draw) read from the catalog, from a clean memory. */
async function homeData() { resetHome(); return loadHome(); }
const refs = (r) => r.items.map((i) => i.ref);

test("the index's home file is read with the index and kept (sha, rows); read again only when it changes", async () => {
  const { kino, rel, publish } = await setup(doc([{ r: 2, ids: ["1", "2", "3", "4"] }, { r: 1, ids: ["21", "5"] }]));
  assert.deepEqual(stored(kino).rows, [{ r: 2, ids: ["1", "2", "3", "4"] }, { r: 1, ids: ["21", "5"] }]);
  assert.ok(stored(kino).sha);
  rel.reset();
  await ensureFresh({ force: true, key });
  assert.equal(rel.fetches["home.json.gz.enc"], undefined, "same sha: not downloaded again");
  publish(doc([{ r: 3, ids: ["21"] }], 2));
  await ensureFresh({ force: true, key });
  assert.equal(rel.fetches["home.json.gz.enc"], 1);
  assert.deepEqual(stored(kino).rows, [{ r: 3, ids: ["21"] }]);
});

test("no home in the index, a failed download, or a file that is not one: the last rows stay", async () => {
  const { kino, rel, publish } = await setup(doc([{ r: 2, ids: ["1", "2", "3", "4"] }]));
  const before = kino.storage.get("home");
  publish(null);
  assert.equal(await ensureFresh({ force: true, key }), true, "an older index (no home) reads fine");
  assert.equal(kino.storage.get("home"), before);
  publish(doc([{ r: 3, ids: ["21"] }], 3));
  rel.tamper.add("home.json.gz.enc");
  await ensureFresh({ force: true, key });
  assert.ok(kino.storage.get("homeTry"), "the failed try is noted");
  assert.equal(kino.storage.get("home"), before, "a file that does not match its sha");
  rel.tamper.delete("home.json.gz.enc");
  kino.storage.remove("homeTry"); // a failed try waits a minute
  publish(doc([{ r: 99, ids: ["1"] }, { r: 2, ids: [] }, "x"], 4));
  await ensureFresh({ force: true, key });
  assert.equal(JSON.parse(kino.storage.get("home")).rows.length, 0, "a valid file with no usable row is stored: it says none today");
  const none = await setup(null);
  assert.equal(none.kino.storage.get("home"), null);
});

test("cleanHome: rows 1-8 once each, at most 40 ids, no repeats, at most 50 KB", () => {
  assert.equal(cleanHome({ v: 2, rows: [] }), null);
  const rows = cleanHome({ v: 1, rows: [{ r: 1, ids: range(1, 60) }, { r: 1, ids: ["9"] }, { r: 9, ids: ["1"] }, { r: 2, ids: ["5", 5, "6"] }] });
  assert.equal(rows.length, 2);
  assert.equal(rows[0].ids.length, 40);
  assert.deepEqual(rows[1], { r: 2, ids: ["5", "6"] });
  const big = cleanHome({ v: 1, rows: Array.from({ length: 8 }, (_, i) => ({ r: i + 1, ids: Array.from({ length: 40 }, (_, n) => "9".repeat(95) + n) })) });
  assert.ok(JSON.stringify(big).length <= 50000);
});

test("home() shows the curated rows first: only titles that are imported, not hidden, and rows with 4 or more", async () => {
  const { plugin, kino } = await setup(doc([
    { r: 1, ids: ["21", "1", "22", "2", "999", "3"] }, // 999 is not in the catalog
    { r: 5, ids: ["1", "2", "3"] }, // 3 titles: not shown
    { r: 7, ids: ["4", "5", "6", "7", "8"] },
  ]));
  kino.storage.set("noCopy", JSON.stringify([["2", Date.now()]]));
  const rows = await plugin.home();
  assert.deepEqual(rows.slice(0, 2).map((r) => r.id), ["home.1", "home.7"]);
  assert.equal(rows[0].title, "Tendencias");
  assert.deepEqual(rows[0].items.map((i) => i.ref), ["s:21", "m:1", "s:22", "m:3"]);
  assert.equal(rows[0].ref, "browse:h:a:1");
  assert.equal(rows[1].title, "Las más vistas: películas");
  assert.ok(rows.some((r) => r.id === "recent"), "then what was there");
  assert.ok(!rows.some((r) => r.id === "home.5"));
});

test("the Películas / Series sections read the curated rows first, each with its kind (a mixed row keeps the section's kind)", async () => {
  const { plugin } = await setup(doc([
    { r: 1, ids: ["21", "1", "22", "2", "23", "3", "24", "4", "25", "5"] },
    { r: 3, ids: ["21", "22", "23", "24", "25"] },
    { r: 2, ids: ["6", "7", "8", "9", "10"] },
  ]));
  const data = await homeData();
  const ids = (d, id) => d.rows.find((r) => r.id === id).items.map((i) => i.ref);
  assert.deepEqual(ids(data, "home.2"), ["m:6", "m:7", "m:8", "m:9", "m:10"], "Tendencias de películas");
  assert.deepEqual(ids(data, "home.3"), ["s:21", "s:22", "s:23", "s:24", "s:25"], "Tendencias de series");
  const movies = sectionData(data, "kind.m");
  assert.deepEqual(ids(movies, "home.1"), ["m:1", "m:2", "m:3", "m:4", "m:5"], "the mixed row keeps the movies");
  assert.ok(movies.rows.some((r) => r.id === "home.2") && !movies.rows.some((r) => r.id === "home.3"), "the series row is not a movies row");
  assert.equal(movies.rows.find((r) => r.id === "home.1").ref, "browse:h:a:1");
  const series = sectionData(data, "kind.s");
  assert.deepEqual(ids(series, "home.1"), ["s:21", "s:22", "s:23", "s:24", "s:25"]);
  assert.ok(series.rows.some((r) => r.id === "home.3") && series.rows.some((r) => r.id === "recentTv"));
  void plugin;
});

test("a curated row's Ver todo pages its titles (browse:h:<kind>:<row>)", async () => {
  const { plugin } = await setup(doc([{ r: 1, ids: ["21", "1", "22", "2", "999", "3"] }]));
  const all = await plugin.browse("browse:h:a:1", null);
  assert.deepEqual(all.items.map((i) => i.ref), ["s:21", "m:1", "s:22", "m:2", "m:3"]);
  assert.deepEqual((await plugin.browse("browse:h:m:1", null)).items.map((i) => i.ref), ["m:1", "m:2", "m:3"]);
  assert.deepEqual((await plugin.browse("browse:h:a:4", null)).items, [], "a row the file does not have is empty");
  for (const bad of ["browse:h:x:1", "browse:h:a:99", "browse:h:a"]) await assert.rejects(plugin.browse(bad, null), (e) => e.code === "not_found", bad);
});

test("without a home file nothing changes: no curated row", async () => {
  const { plugin } = await setup(null);
  assert.ok(!(await plugin.home()).some((r) => r.id.startsWith("home.")));
});

import { checkOutput } from "../sdk/contract.mjs";
test("Kino's own checker keeps every row of home() and section(): valid ids, at most 20 rows", async () => {
  const { plugin, kino } = await setup(doc(range(1, 8).map((r) => ({ r, ids: ["1", "2", "3", "4", "21", "22"] }))));
  const rows = await plugin.home();
  assert.ok(rows.length >= 8 && rows.length <= 20);
  const out = checkOutput("home", rows, manifest);
  assert.deepEqual(out.drops, []);
  assert.equal(out.value.length, rows.length);
  const sec = checkOutput("section", await plugin.section(), manifest);
  assert.deepEqual(sec.drops, []);
  assert.ok(kino);
});

test("resolve's forced index read never downloads the curated rows; a later ensureFresh does (and after a failure, once the minute is up)", async () => {
  const { kino, rel, publish } = await setup(doc([{ r: 2, ids: ["1", "2", "3", "4"] }]));
  publish(doc([{ r: 3, ids: ["21"] }], 5));
  rel.reset();
  await ensureFresh({ force: true, key, home: false });
  assert.equal(rel.fetches["home.json.gz.enc"], undefined);
  assert.equal(stored(kino).rows[0].r, 2);
  await ensureFresh({ key }); // the index is fresh: the owed rows are read
  assert.equal(rel.fetches["home.json.gz.enc"], 1);
  assert.equal(stored(kino).rows[0].r, 3);
  publish(doc([{ r: 4, ids: ["21"] }], 6));
  await ensureFresh({ force: true, key, home: false });
  rel.tamper.add("home.json.gz.enc");
  await ensureFresh({ key });
  rel.tamper.delete("home.json.gz.enc");
  rel.reset();
  await ensureFresh({ key });
  assert.equal(rel.fetches["home.json.gz.enc"], undefined, "inside the minute: not again");
  kino.storage.set("homeTry", String(Date.now() - 61000));
  await ensureFresh({ key });
  assert.equal(stored(kino).rows[0].r, 4);
});

test("the curated download is bounded by the event's deadline", async () => {
  const { kino, rel, publish } = await setup(doc([{ r: 2, ids: ["1", "2", "3", "4"] }]));
  publish(doc([{ r: 3, ids: ["21"] }], 5));
  await ensureFresh({ force: true, key, deadline: Date.now() + 1000 });
  assert.equal(stored(kino).rows[0].r, 2, "no room left: skipped");
  assert.ok(rel);
});

test("section()'s hero comes from the curated trending row, not from Seguir viendo", async () => {
  const withB = TITLES.map((t) => ({ ...t, b: [0, `b${t.i}.jpg`] }));
  const { plugin } = await setup(doc([{ r: 1, ids: ["21", "22", "23", "24"] }]), withB);
  const sec = await plugin.section();
  assert.equal(sec.hero.title, "Serie 21");
});

test("a file that matches its sha but is not a curated file is remembered by its sha: not downloaded again every minute", async () => {
  const { kino, rel, publish } = await setup(doc([{ r: 2, ids: ["1", "2", "3", "4"] }]));
  publish({ v: 2, rows: "nope" });
  await ensureFresh({ force: true, key });
  assert.equal(rel.fetches["home.json.gz.enc"], 2, "downloaded once for the new sha");
  assert.deepEqual(stored(kino).rows, [{ r: 2, ids: ["1", "2", "3", "4"] }], "the last rows stay");
  assert.equal(stored(kino).sha, rel.index.home.sha256, "the bad file's sha is kept");
  rel.reset();
  kino.storage.remove("homeTry");
  await ensureFresh({ force: true, key });
  await ensureFresh({ key });
  assert.equal(rel.fetches["home.json.gz.enc"], undefined, "same sha: no new download");
  publish(doc([{ r: 3, ids: ["21"] }], 9));
  await ensureFresh({ force: true, key });
  assert.equal(stored(kino).rows[0].r, 3, "a good file after it is read");
});

test("section()'s hero: the trending row has no backdrop, so the next row with one gives it (curated first, history last)", async () => {
  const withB = TITLES.map((t) => (t.k === "m" ? { ...t, b: [0, `b${t.i}.jpg`] } : t)); // only the movies have a backdrop
  const { plugin, kino } = await setup(doc([{ r: 1, ids: ["21", "22", "23", "24"] }]), withB);
  kino.storage.set("seen1", JSON.stringify([{ id: "1", kind: "m", at: Date.now() }]));
  const sec = await plugin.section();
  assert.ok(sec.hero, "a hero");
  assert.match(sec.hero.title, /^Peli /);
  assert.match(sec.hero.image, /\/b\d+\.jpg$|b\d+\.jpg/);
  const none = await setup(doc([{ r: 1, ids: ["21", "22", "23", "24"] }]));
  assert.equal((await none.plugin.section()).hero, undefined, "no backdrop anywhere: no hero");
});

test("a file that matches its sha but cannot be opened (wrong iv: decrypt fails) is remembered by its sha too, not downloaded every minute", async () => {
  const { kino, rel, publish } = await setup(doc([{ r: 2, ids: ["1", "2", "3", "4"] }]));
  publish(doc([{ r: 3, ids: ["21"] }], 7), { iv: "00".repeat(12) });
  await ensureFresh({ force: true, key });
  assert.equal(rel.fetches["home.json.gz.enc"], 2, "downloaded once for the new sha");
  assert.deepEqual(stored(kino).rows, [{ r: 2, ids: ["1", "2", "3", "4"] }], "the last rows stay");
  assert.equal(stored(kino).sha, rel.index.home.sha256, "its sha is kept");
  rel.reset();
  kino.storage.remove("homeTry");
  await ensureFresh({ force: true, key });
  await ensureFresh({ key });
  assert.equal(rel.fetches["home.json.gz.enc"], undefined, "same sha: no new download");
  rel.tamper.add("home.json.gz.enc");
  publish(doc([{ r: 4, ids: ["21"] }], 8));
  rel.tamper.add("home.json.gz.enc");
  await ensureFresh({ force: true, key });
  assert.ok(kino.storage.get("homeTry"), "a file that does not match its sha is still just a failed try, tried again");
});

test("a new curated file that the catch-up reads asks for the home data again (the index changed, the catalog did not)", async () => {
  const { plugin, publish, kino } = await setup(doc([{ r: 1, ids: ["1", "2", "3", "4"] }]));
  const evn = (name, state) => ({ name, state, route: main, device: "phone" });
  let state = (await plugin.screenEvent(evn("open", {}))).state;
  state = { ...state, ...(await plugin.screenEvent(evn("homeTick", state))).state };
  assert.equal(state.homeLoad, false);
  publish(doc([{ r: 1, ids: ["5", "6", "7", "8"] }], 2));
  kino.storage.remove("nextRead");
  const r = await plugin.screenEvent(evn("catchUp", state));
  assert.equal(r.state.catchUp, false);
  assert.equal(r.state.homeLoad, true, "the data is read again with the new curated rows");
});

test("the curated file's logos ({ title id: TMDB file_path }) are checked, kept with the rows, and reach the data of every title the home shows", async () => {
  assert.deepEqual(cleanLogos({ logos: { 1: "/abc.png", 2: "/ok-1_2.svg", 3: "https://evil.test/x.png", 4: "x.png", 5: 7, "a:b": "/z.png" } }), { 1: "/abc.png", 2: "/ok-1_2.svg" });
  assert.deepEqual(cleanLogos({}), {});
  assert.deepEqual(cleanLogos({ logos: [1] }), {});
  const logos = { 1: "/l1.png", 2: "/l2.png", 21: "/l21.png", 11: "/l11.png" };
  const { kino, rel, publish } = await setup(null);
  publish({ v: 1, at: 1, rows: [{ r: 1, ids: ["1", "2", "3", "4"] }, { r: 4, ids: ["21", "22", "23", "24"] }], logos });
  await ensureFresh({ force: true, key });
  assert.deepEqual(stored(kino).logos, logos, "kept beside the rows");
  const data = await homeData();
  assert.equal(data.logo.m1, "https://image.tmdb.org/t/p/w500/l1.png");
  assert.equal(data.logo.m2, "https://image.tmdb.org/t/p/w500/l2.png");
  assert.equal(data.logo.s21, "https://image.tmdb.org/t/p/w500/l21.png", "every title the home shows: the TV draws its logo on focus");
  // a file with no logos, or an index that does not name the file, leaves the last ones
  publish({ v: 1, at: 2, rows: [{ r: 1, ids: ["1", "2", "3", "4"] }] });
  await ensureFresh({ force: true, key });
  assert.deepEqual(stored(kino).logos, {}, "a new file that has none says none");
  void rel;
});

test("a home file stored by an older plugin (same sha, no logos kept) is read again once, and the home data is rebuilt with the logos", async () => {
  const logos = { 1: "/l1.png" };
  const { kino, rel, publish } = await setup(null);
  publish({ v: 1, at: 1, rows: [{ r: 1, ids: ["1", "2", "3", "4"] }], logos });
  await ensureFresh({ force: true, key });
  const mine = stored(kino);
  // what 0.4.1 kept: the same sha and rows, no `logos`
  const old = { sha: mine.sha, at: mine.at, rows: mine.rows };
  kino.storage.set("home", JSON.stringify(old));
  kino.storage.remove("homeTry");
  const before = await homeData();
  assert.deepEqual(before.logo, {}, "no logo yet");
  const was = rel.fetches["home.json.gz.enc"] || 0;
  await ensureFresh({ force: false, key });
  assert.equal(rel.fetches["home.json.gz.enc"], was + 1, "read again though the sha matches");
  assert.deepEqual(stored(kino).logos, logos);
  assert.equal(homeStale(), true, "the data was built without them: stale");
  assert.equal((await loadHome()).logo.m1, "https://image.tmdb.org/t/p/w500/l1.png");
  await ensureFresh({ force: false, key });
  assert.equal(rel.fetches["home.json.gz.enc"], was + 1, "and only once");
});

test("the stored index names home A (kept without logos), the live index home B (with logos): after open, the catch-up reads the live index and HomeData.logo is filled", async () => {
  const { plugin, kino, publish } = await setup(null);
  publish({ v: 1, at: 1, rows: [{ r: 1, ids: ["1", "2", "3", "4"] }] }); // home A
  await ensureFresh({ force: true, key });
  const a = stored(kino);
  kino.storage.set("home", JSON.stringify({ sha: a.sha, at: a.at, rows: a.rows })); // what an older plugin kept: no logos
  assert.ok(Number(kino.storage.get("nextRead")) > Date.now(), "the stored index is not due yet");
  publish({ v: 1, at: 2, rows: [{ r: 1, ids: ["1", "2", "3", "4"] }], logos: { 1: "/l1.png" } }); // home B, same base and head
  const evn = (name, state) => ({ name, state, route: main, device: "phone" });
  let state = (await plugin.screenEvent(evn("open", {}))).state;
  state = { ...state, ...(await plugin.screenEvent(evn("catchUp", state))).state };
  assert.equal(state.homeLoad, true, "a refresh that only changed the home marks the data stale");
  state = { ...state, ...(await plugin.screenEvent(evn("homeTick", state))).state };
  assert.equal((await loadHome()).logo.m1, "https://image.tmdb.org/t/p/w500/l1.png");
  assert.deepEqual(stored(kino).logos, { 1: "/l1.png" });
});

test("scripts/gen-home.mjs over a schema-3 release: the same rows as the imported catalog, with no title file and no stored index to lean on", async () => {
  const { generate } = await import("../scripts/gen-home.mjs");
  const { rel } = await setup(null);
  const want = await homeData();
  rel.reset();
  const made = await generate({ key, fetchImpl: rel.fetchImpl });
  assert.ok(made.rows.some((r) => r.items.length));
  assert.deepEqual(made.rows, want.rows);
  assert.equal(rel.hits.filter(([, name]) => name.startsWith("t/")).length, 0, "no title file is downloaded");
  assert.ok(rel.fetches["index-v3.json"] >= 1, "the index is read from the network, not from storage");
});

test("a first install reads the curated file once its rows can be drawn, never before: it would hold the bar at 0 %", async () => {
  const rel = release();
  const parts = [TITLES.slice(0, 12), TITLES.slice(12)].map((titles, n) => rel.put(`base-1-part-0${n}.json.gz.enc`, { v: 1, type: "base", base: 1, part: n, parts: 2, seq: 5, pre: PRE, img: IMG, titles }, { titles: titles.length }));
  rel.setIndex({ schema: 1, head: 5, base: { id: 1, seq: 5, parts }, chunks: [], oldest: 5, home: rel.put("home.json.gz.enc", doc([{ r: 1, ids: ["1", "2", "3", "4"] }])) });
  const { kino } = createKino(manifest, { fetchImpl: rel.fetchImpl, storageFile: join(dir, `s-${randomBytes(4).toString("hex")}.json`) });
  globalThis.kino = { ...kino, secret: () => key };
  await ensureFresh({ force: true, key });
  for (let n = 0; n < 20 && !status().usable; n++) {
    assert.equal(rel.fetches["home.json.gz.enc"], undefined, "not while nothing can be drawn");
    await step({ key, budgetMs: 1 });
  }
  assert.equal(rel.fetches["home.json.gz.enc"], 1, "in the step that made the catalog usable");
  for (let n = 0; n < 20 && !status().ready; n++) await step({ key });
  await ensureFresh({ key });
  assert.equal(rel.fetches["home.json.gz.enc"], 1, "and once");
  assert.deepEqual(stored(globalThis.kino).rows, [{ r: 1, ids: ["1", "2", "3", "4"] }]);
});
