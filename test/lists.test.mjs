// The buckets (src/catalog/lists.js) sync keeps beside recentM / recentS / genres, and the `ok` of a title.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import { createKino } from "../sdk/kino-shim.mjs";
import { step } from "../src/catalog/sync.js";
import { bucketKeys, merge, pick, CAP } from "../src/catalog/lists.js";
import { key, release } from "./helpers.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(readFileSync(join(root, "kino-plugin.json"), "utf8"));
const PRE = [["https://cdn.a.test/", "cdn.a.test", null]];
const IMG = ["https://img.test/p/"];
const mv = (i, g, ok) => ({ i: String(i), k: "m", t: `Peli ${i}`, y: 2000, g, ...(ok ? { ok: 1 } : {}), p: [0, `${i}.jpg`], s: [[0, `m${i}`, "L8"]] });
const sr = (i, g, ok) => ({ i: String(i), k: "s", t: `Serie ${i}`, y: 2000, g, ...(ok ? { ok: 1 } : {}), p: [0, `${i}.jpg`], e: [[1, 1, [[0, `s${i}`, "L8"]]]] });
const TITLES = [mv(1, "Drama", 1), mv(2, "Drama, Comedia"), sr(3, "Anime, Acción", 1), sr(4, "Anime, Acción"), sr(5, "Donghua, Acción"), mv(6, "Documental, Historia", 1)];

let dir;
test.before(() => { dir = mkdtempSync(join(tmpdir(), "mv-lists-")); });
test.after(() => { delete globalThis.kino; rmSync(dir, { recursive: true, force: true }); });

function install(titles, { chunk } = {}) {
  const rel = release();
  const part = rel.put("base-1-part-00.json.gz.enc", { v: 1, type: "base", base: 1, part: 0, parts: 1, seq: 5, pre: PRE, img: IMG, titles }, { titles: titles.length });
  const chunks = chunk ? [rel.put("chunk-1-6-7.json.gz.enc", { v: 1, type: "chunk", n: 1, from: 6, to: 7, pre: PRE, img: IMG, ...chunk }, { n: 1, from: 6, to: 7, sealed: false })] : [];
  rel.setIndex({ schema: 1, cipher: "aes-256-gcm", head: chunk ? 7 : 5, at: "2026-12-01T00:00:00Z", base: { id: 1, seq: 5, parts: [part] }, chunks, oldest: chunk ? 6 : 5 });
  const { kino } = createKino(manifest, { fetchImpl: rel.fetchImpl, storageFile: join(dir, `s-${randomBytes(4).toString("hex")}.json`) });
  globalThis.kino = kino;
  return { rel, kino };
}
async function run(opts = { key }) { for (let n = 0; n < 2000; n++) if ((await step(opts)).done) return n; assert.fail("never done"); }
const json = (k, name) => JSON.parse(k.storage.get(name));

test("bucketKeys: kind, genre of a kind, category of a kind, genre inside a category", () => {
  assert.deepEqual(bucketKeys("m", "Drama, Comedia"), ["m", "m/Drama", "m/Comedia"]);
  assert.deepEqual(bucketKeys("s", "Anime, Acción, Aventura"), ["s", "s/Acción", "s/Aventura", "Anime:s", "Anime/Acción", "Anime/Aventura"]);
  assert.deepEqual(bucketKeys("s", "Dorama"), ["s", "Dorama:s"]);
  assert.deepEqual(bucketKeys("m", "Drama, Drama"), ["m", "m/Drama"]);
  assert.deepEqual(bucketKeys("m", undefined), ["m"]);
});

test("pick: ok first; fewer than minOk ok are completed with the newest of the rest; hidden ids never", () => {
  const b = [["9", "7", "5"], ["8", "6", "4", "3"]];
  assert.deepEqual(pick(b, null, 12, 6), ["9", "7", "5", "8", "6", "4", "3"]);
  assert.deepEqual(pick(b, null, 5, 6), ["9", "7", "5", "8", "6"]);
  assert.deepEqual(pick(b, null, 12, 3), ["9", "7", "5"]);
  assert.deepEqual(pick(b, new Set(["7", "8"]), 12, 6), ["9", "5", "6", "4", "3"]);
  assert.deepEqual(pick(undefined, null, 12, 6), []);
  assert.deepEqual(merge([["9", "3"], ["4"]], [["5"], ["8", "1"]]), [["9", "5", "3"], ["8", "4", "1"]]);
});

test("a base fills the buckets: ok apart from the rest, newest first, per kind, genre and category", async () => {
  const { kino } = install(TITLES);
  await run();
  const b = json(kino, "buckets");
  assert.deepEqual(b.m, [["6", "1"], ["2"]]);
  assert.deepEqual(b.s, [["3"], ["5", "4"]]);
  assert.deepEqual(b["m/Drama"], [["1"], ["2"]]);
  assert.deepEqual(b["m/Comedia"], [[], ["2"]]);
  assert.deepEqual(b["s/Acción"], [["3"], ["5", "4"]]);
  assert.deepEqual(b["Anime:s"], [["3"], ["4"]]);
  assert.deepEqual(b["Anime/Acción"], [["3"], ["4"]]);
  assert.deepEqual(b["Donghua:s"], [[], ["5"]]);
  assert.deepEqual(b["Documental:m"], [["6"], []]);
  assert.deepEqual(b["Documental/Historia"], [["6"], []]);
  assert.equal(b["Anime:m"], undefined);
  assert.deepEqual(json(kino, "cats"), { m: 3, s: 3, Anime: 2, Donghua: 1, Documental: 1 });
  assert.equal((await kino.catalog.get(["t:1"]))[0].data.ok, 1);
  assert.equal((await kino.catalog.get(["t:2"]))[0].data.ok, undefined);
});

test("the buckets are the same whatever the step size (cut anywhere, resumed)", async () => {
  const a = install(TITLES);
  await run();
  const want = a.kino.storage.get("buckets");
  const b = install(TITLES);
  await run({ key, batch: 1, batches: 1 });
  assert.equal(b.kino.storage.get("buckets"), want);
});

test("a bucket keeps at most CAP ok and CAP rest ids, the newest", async () => {
  const many = Array.from({ length: CAP * 2 + 20 }, (_, n) => mv(1000 + n, "Drama", n % 2 === 0));
  const { kino } = install(many);
  await run();
  const b = json(kino, "buckets");
  assert.equal(b.m[0].length, CAP);
  assert.equal(b.m[1].length, CAP);
  assert.equal(b.m[0][0], String(1000 + CAP * 2 + 18)); // the newest ok
  assert.ok(b.m[0].every((id) => Number(id) % 2 === 0) && b.m[1].every((id) => Number(id) % 2 === 1));
  assert.equal(b["m/Drama"][0].length, CAP);
  assert.equal(json(kino, "recentM").length, many.length, "the full recent list is still whole");
});

test("a chunk that changes ok and g moves the title between buckets; one that drops its last server removes it", async () => {
  const chunk = {
    titles: [{ i: "2", k: "m", t: "Peli 2", y: 2000, g: "Anime, Acción", ok: 1, p: [0, "2.jpg"] }, { i: "4", k: "s", t: "Serie 4", y: 2000, g: "Anime, Acción", p: [0, "4.jpg"] }],
    servers: [["4", 1, 1, 0, "s4", "L8", 0]],
  };
  const { kino } = install(TITLES, { chunk });
  await run();
  const b = json(kino, "buckets");
  assert.deepEqual(b.m, [["6", "2", "1"], []]);
  assert.equal(b["m/Comedia"], undefined, "no longer a Comedia");
  assert.deepEqual(b["m/Drama"], [["1"], []]);
  assert.deepEqual(b["Anime:m"], [["2"], []]);
  assert.deepEqual(b["Anime:s"], [["3"], []], "title 4 left with its last server");
  assert.deepEqual(b.s, [["3"], ["5"]]);
  assert.deepEqual(json(kino, "recentS"), ["5", "3"]);
});

test("a chunk that only changes a title's servers keeps its ok and g in the buckets", async () => {
  const chunk = { titles: [], servers: [["1", null, null, 0, "m1b", "E4", 1]] };
  const { kino } = install(TITLES, { chunk });
  await run();
  assert.deepEqual(json(kino, "buckets")["m/Drama"], [["1"], ["2"]]);
  assert.equal((await kino.catalog.get(["t:1"]))[0].data.ok, 1);
});
