// trailer(ref): the title's trailer from API KIMDb (door "imdb"); every failure is null.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import { createKino } from "../sdk/kino-shim.mjs";
import { step } from "../src/catalog/sync.js";
import { key, release } from "./helpers.mjs";
import { trailer } from "../src/plugin.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(readFileSync(join(root, "kino-plugin.json"), "utf8"));
const TITLES = [
  { i: "1", k: "m", t: "Matrix", y: 1999, tm: 603, im: "tt0133093", g: [10], p: [0, "1.jpg"], s: [[0, "aaa", "E8"]] },
  { i: "2", k: "m", t: "SinIm", y: 2000, tm: 77, g: [10], p: [0, "2.jpg"], s: [[0, "bbb", "E8"]] },
  { i: "3", k: "s", t: "Dark", y: 2017, tm: 70523, g: [15], p: [0, "3.jpg"], e: [[1, 1, [[0, "d11", "L8"]]]] },
  { i: "4", k: "m", t: "SinIds", y: 2001, g: [10], p: [0, "4.jpg"], s: [[0, "ccc", "E8"]] },
];
let dir;
test.before(() => { dir = mkdtempSync(join(tmpdir(), "mv-trailer-")); });
test.after(() => { delete globalThis.kino; rmSync(dir, { recursive: true, force: true }); });

/** `handler(call, arg)` answers the imdb door; `calls` records them. */
async function setup(handler) {
  const rel = release();
  const part = rel.put("base-1-part-00.json.gz.enc", { v: 1, type: "base", base: 1, part: 0, parts: 1, seq: 5, pre: [["https://voe.test/e/", "voe.test", null]], img: ["https://img.test/p/", "https://img.test/b/"], titles: TITLES }, { titles: TITLES.length });
  rel.setIndex({ schema: 1, cipher: "aes-256-gcm", head: 5, at: "2026-12-01T00:00:00Z", base: { id: 1, seq: 5, parts: [part] }, chunks: [], oldest: 5 });
  const { kino } = createKino(manifest, { fetchImpl: rel.fetchImpl, storageFile: join(dir, `s-${randomBytes(4).toString("hex")}.json`) });
  const calls = [];
  globalThis.kino = { ...kino, plugins: { call: async (alias, call, arg) => { calls.push({ alias, call, arg }); return handler(call, arg); } } };
  for (let n = 0; n < 500; n++) if ((await step({ key })).done) break;
  return calls;
}
const SRC = [{ url: "https://imdb-video.media-imdb.com/a.m3u8", mime: "application/x-mpegURL", height: 1080 }];
const OK = { sources: SRC, expiresInSeconds: 600, thumbnail: "https://m.media-amazon.com/t.jpg", name: "Matrix: Trailer", subtitles: [{ url: "x" }] };

test("movie with im: no fromTmdb, trailer({id: im})", async () => {
  const calls = await setup(() => OK);
  assert.deepEqual(await trailer("m:1"), { sources: SRC, expiresInSeconds: 600, thumbnail: OK.thumbnail, title: "Matrix: Trailer" });
  assert.deepEqual(calls.map((c) => [c.alias, c.call, c.arg]), [["imdb", "trailer", { id: "tt0133093" }]]);
});

test("no im: fromTmdb first (movie / series), title falls back to the catalog's", async () => {
  let calls = await setup((c) => (c === "fromTmdb" ? { id: "tt0000077" } : { sources: SRC }));
  assert.equal((await trailer("m:2")).title, "SinIm");
  assert.deepEqual(calls.map((c) => [c.call, c.arg]), [["fromTmdb", { tmdb: 77, kind: "movie" }], ["trailer", { id: "tt0000077" }]]);
  calls = await setup((c) => (c === "fromTmdb" ? { id: "tt0000070" } : { sources: SRC }));
  await trailer("s:3");
  assert.deepEqual(calls[0].arg, { tmdb: 70523, kind: "series" });
});

test("an old answer with only url/mime is one source", async () => {
  await setup(() => ({ url: "https://imdb-video.media-imdb.com/a.mp4", mime: "video/mp4" }));
  assert.deepEqual((await trailer("m:1")).sources, [{ url: "https://imdb-video.media-imdb.com/a.mp4", mime: "video/mp4" }]);
});

test("every failure is null", async () => {
  await setup((c) => (c === "fromTmdb" ? null : OK));
  assert.equal(await trailer("m:2"), null);
  assert.equal(await trailer("m:4"), null);
  assert.equal(await trailer("zzz"), null);
  assert.equal(await trailer("m:999"), null);
  assert.equal(await trailer("s:1"), null);
  await setup(() => null);
  assert.equal(await trailer("m:1"), null);
  await setup(() => { throw Object.assign(new Error("x"), { code: "provider_missing" }); });
  assert.equal(await trailer("m:1"), null);
  await setup(() => { throw new Error("boom"); });
  assert.equal(await trailer("m:1"), null);
});

test("works without timers (Kino's sandbox has no setTimeout/clearTimeout)", async () => {
  await setup((call) => (call === "trailer" ? { sources: [{ url: "https://imdb-video.media-imdb.com/a.mp4", mime: "video/mp4", height: 720 }] } : null));
  const saved = { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout };
  delete globalThis.setTimeout; delete globalThis.clearTimeout;
  try {
    const r = await trailer("m:1");
    assert.equal(r && r.sources[0].height, 720);
  } finally { Object.assign(globalThis, saved); }
});
