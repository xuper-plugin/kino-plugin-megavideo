// Kino's Home from the install on: before the catalog is on the device its rows come from La cartelera's small file.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { createKino } from "../sdk/kino-shim.mjs";
import { checkOutput } from "../sdk/contract.mjs";
import { clearCartelera } from "../src/data/cartelera.js";
import { step } from "../src/catalog/sync.js";
import { key, release, sealTitle } from "./helpers.mjs";
import { home, section, details, episodes, resolve } from "../src/plugin.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(readFileSync(join(root, "kino-plugin.json"), "utf8"));
let dir, n = 0;
test.before(() => { dir = mkdtempSync(join(tmpdir(), "mv-first-")); globalThis.__realSupporter = true; });
test.after(() => { delete globalThis.__realSupporter; delete globalThis.kino; rmSync(dir, { recursive: true, force: true }); });

const card = (k, i, o = {}) => ({ id: k + i, ref: `${k}:${i}`, title: "T " + i, kind: k === "s" ? "series" : "movie", year: "2026",
  poster: `https://image.tmdb.org/t/p/w342/${i}.jpg`, backdrop: `https://image.tmdb.org/t/p/w780/${i}.jpg`, ids: { tmdb: i }, ...o });
const six = (k, from) => Array.from({ length: 6 }, (_, j) => card(k, from + j));
const FILE = { v: 1, at: 1, hero: [card("m", 1), card("s", 2), card("m", 3)].map((c) => ({ card: c })), top10: [],
  rows: [{ id: "episodes", title: "Nuevos capítulos", titleEn: "New episodes", items: six("s", 10).map((c) => ({ ...c, badge: "T1 · E3" })) },
    { id: "cine", title: "Cine", titleEn: "Cinema", items: six("m", 20) }] };

/** A fresh install: empty storage and catalog; the cartelera served unless `away`; `titles`: id -> sealed title file. */
function install({ away = false, titles = {} } = {}) {
  const hits = [];
  const fetchImpl = async (url) => {
    hits.push(String(url));
    if (!away && /cartelera\.json\.gz$/.test(url)) return new Response(gzipSync(JSON.stringify(FILE)), { status: 200 });
    const t = /\/t\/\d\d\/(\d+)\.enc$/.exec(String(url));
    return t && titles[t[1]] ? new Response(titles[t[1]], { status: 200 }) : new Response("no", { status: 404 });
  };
  const { kino } = createKino(manifest, { fetchImpl, storageFile: join(dir, `s${n++}.json`) });
  globalThis.kino = { ...kino, secret: () => key };
  clearCartelera();
  return { kino: globalThis.kino, hits };
}

test("a fresh install, the welcome untouched: rows of films and series with their TMDB id, from the small file alone", async () => {
  const { hits, kino } = install();
  const rows = await home();
  assert.deepEqual(rows.map((r) => r.id), ["cart.hero", "cart.episodes", "cart.cine"]);
  const items = rows.flatMap((r) => r.items);
  assert.ok(items.every((i) => i.ids.tmdb > 0 && i.poster && i.badge === undefined));
  assert.deepEqual(new Set(items.map((i) => i.kind)), new Set(["movie", "series"]));
  assert.deepEqual(rows[1].items[0].badges, ["T1 · E3"]);
  checkOutput("home", rows, manifest);
  assert.ok(hits.every((u) => /cartelera\.json\.gz$/.test(u)), "no catalog download: " + hits);
  assert.equal(kino.storage.get("supporter"), null);
  hits.length = 0;
  assert.deepEqual(await home(), rows);
  assert.equal(hits.length, 0, "kept: not asked again");
  assert.ok((await section()).hero);
});

test("a fresh install with the small file away: no rows, nothing thrown", async () => {
  install({ away: true });
  assert.deepEqual(await home(), []);
});

test("a card of those rows opens and plays with no catalog", async () => {
  const sv = [["https://cdn.test/a/index.m3u8", "L", 8, null, null, "zapptv"]];
  const file = sealTitle({ v: 1, i: "10", sv: 1, upsert: [
    { id: "t:10", title: "T 10", sort: 0, data: { k: "s", t: "T 10", eb: 1, sv: 1, e: "1.3" } },
    { id: "e:10:0", title: "", sort: 0, data: { "1.3": sv, sv: 1 } }] });
  const { kino } = install({ titles: { 10: file } });
  await home();
  assert.equal((await details("s:10")).title, "T 10");
  assert.deepEqual((await episodes("s:10")).episodes.map((e) => e.ref), ["e:10:1:3"]);
  assert.equal((await resolve("e:10:1:3")).url, sv[0][0]);
  // the first import starts from an empty catalog: the title is read again, not refused by the 10-minute floor
  await kino.catalog.clear();
  assert.equal((await resolve("e:10:1:3")).url, sv[0][0]);
});

test("catalog ready: the catalog's rows, and the cartelera is not asked for", async () => {
  const rel = release();
  const movie = (i) => ({ i: String(i), k: "m", t: `Peli ${i}`, y: 2000, g: [15], p: [0, `${i}.jpg`], s: [[0, `m${i}`, "L8"]], tm: i });
  const part = rel.put("base-1-part-00.json.gz.enc", { v: 1, type: "base", base: 1, part: 0, parts: 1, seq: 5, pre: [["https://voe.test/e/", "voe.test", null]], img: ["https://img.test/p/"], titles: [1, 2, 3].map(movie) }, { titles: 3 });
  rel.setIndex({ schema: 1, cipher: "aes-256-gcm", head: 5, at: "2026-12-01T00:00:00Z", base: { id: 1, seq: 5, parts: [part] }, chunks: [], oldest: 5 });
  const hits = [];
  const { kino } = createKino(manifest, { fetchImpl: (u, o) => { hits.push(String(u)); return rel.fetchImpl(u, o); }, storageFile: join(dir, `s${n++}.json`) });
  globalThis.kino = { ...kino, secret: () => key };
  clearCartelera();
  for (let k = 0; k < 20 && !(await step({ key })).done; k++);
  hits.length = 0;
  const rows = await home();
  assert.equal(rows[0].id, "recent");
  assert.ok(!hits.some((u) => /cartelera/.test(u)));
});
