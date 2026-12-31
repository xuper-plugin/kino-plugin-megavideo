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
import { titleRecords } from "../src/catalog/records.js";
import { bucketKeys, merge, pick, CAP, buildLists, emptyLists, addTo, listValues, applyRows } from "../src/catalog/lists.js";
import { key, release, gc } from "./helpers.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(readFileSync(join(root, "kino-plugin.json"), "utf8"));
const PRE = [["https://cdn.a.test/", "cdn.a.test", null]];
const IMG = ["https://img.test/p/"];
const mv = (i, g, ok) => ({ i: String(i), k: "m", t: `Peli ${i}`, y: 2000, g: gc(g), ...(ok ? { ok: 1 } : {}), p: [0, `${i}.jpg`], s: [[0, `m${i}`, "L8"]] });
const sr = (i, g, ok) => ({ i: String(i), k: "s", t: `Serie ${i}`, y: 2000, g: gc(g), ...(ok ? { ok: 1 } : {}), p: [0, `${i}.jpg`], e: [[1, 1, [[0, `s${i}`, "L8"]]]] });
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
  assert.deepEqual(bucketKeys("m", [15, 13]), ["m", "m/15", "m/13"]);
  assert.deepEqual(bucketKeys("s", [1, 10, 11]), ["s", "s/10", "s/11", "1:s", "1/10", "1/11"]);
  assert.deepEqual(bucketKeys("s", [2]), ["s", "2:s"]);
  assert.deepEqual(bucketKeys("m", [15, 15]), ["m", "m/15"]);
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
  assert.deepEqual(b["m/15"], [["1"], ["2"]]);
  assert.deepEqual(b["m/13"], [[], ["2"]]);
  assert.deepEqual(b["s/10"], [["3"], ["5", "4"]]);
  assert.deepEqual(b["1:s"], [["3"], ["4"]]);
  assert.deepEqual(b["1/10"], [["3"], ["4"]]);
  assert.deepEqual(b["5:s"], [[], ["5"]]);
  assert.deepEqual(b["3:m"], [["6"], []]);
  assert.deepEqual(b["3/18"], [["6"], []]);
  assert.equal(b["1:m"], undefined);
  assert.deepEqual(json(kino, "cats"), { m: 3, s: 3, 1: 2, 5: 1, 3: 1 });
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
  assert.equal(b["m/15"][0].length, CAP);
  assert.equal(json(kino, "recentM").length, many.length, "the full recent list is still whole");
});

test("a chunk that changes ok and g moves the title between buckets; one that drops its last server removes it", async () => {
  const chunk = {
    titles: [{ i: "2", k: "m", t: "Peli 2", y: 2000, g: [1, 10], ok: 1, p: [0, "2.jpg"] }, { i: "4", k: "s", t: "Serie 4", y: 2000, g: [1, 10], p: [0, "4.jpg"] }],
    servers: [["4", 1, 1, 0, "s4", "L8", 0]],
  };
  const { kino } = install(TITLES, { chunk });
  await run();
  const b = json(kino, "buckets");
  assert.deepEqual(b.m, [["6", "2", "1"], []]);
  assert.equal(b["m/13"], undefined, "no longer a Comedia");
  assert.deepEqual(b["m/15"], [["1"], []]);
  assert.deepEqual(b["1:m"], [["2"], []]);
  assert.deepEqual(b["1:s"], [["3"], []], "title 4 left with its last server");
  assert.deepEqual(b.s, [["3"], ["5"]]);
  assert.deepEqual(json(kino, "recentS"), ["5", "3"]);
});

test("a chunk that only changes a title's servers keeps its ok and g in the buckets", async () => {
  const chunk = { titles: [], servers: [["1", null, null, 0, "m1b", "E4", 1]] };
  const { kino } = install(TITLES, { chunk });
  await run();
  assert.deepEqual(json(kino, "buckets")["m/15"], [["1"], ["2"]]);
  assert.equal((await kino.catalog.get(["t:1"]))[0].data.ok, 1);
});

// ---- facets: year and language for the Explorar screen ----

import { facetKeys, langsOf, recentYears } from "../src/catalog/lists.js";
const Y = new Date().getFullYear();

test("facetKeys: kind, decade, a recent year, the languages in the order LES", () => {
  assert.deepEqual(facetKeys("m", Y, "SL"), ["k:m", `y:m:2020s`, `y:m:${Y}`, "l:m:L", "l:m:S"]);
  assert.deepEqual(facetKeys("s", 2005, "E"), ["k:s", "y:s:2000s", "l:s:E"]);
  assert.deepEqual(facetKeys("m", 1950, undefined), ["k:m", "y:m:older"]);
  assert.deepEqual(facetKeys("m", undefined, "x"), ["k:m"]);
  assert.equal(langsOf("SEL"), "LES");
  assert.equal(recentYears().length, 8);
});

test("records keep `l` in the fixed order and drop it when it names no language", () => {
  const t = { i: "5", k: "m", t: "X", l: "SL", s: [[0, "a", "L8"]] };
  assert.equal(titleRecords({ pre: PRE, img: IMG }, t)[0].data.l, "LS");
  assert.equal("l" in titleRecords({ pre: PRE, img: IMG }, { ...t, l: "zz" })[0].data, false);
});

test("facets and gnames are kept on import and change with a chunk; a removed title leaves them", async () => {
  const withL = (m, y, l) => ({ ...m, y, l });
  const titles = [withL(mv(1, "Drama", 1), Y, "LS"), withL(mv(2, "Comedia"), 2005, "E"), withL(sr(3, "Drama, Acción", 1), Y - 1, "L"), withL(mv(4, "Drama"), 1980)];
  const chunk = { titles: [{ i: "2", k: "m", t: "Peli 2", y: Y, l: "LE", ok: 1, g: [13], p: [0, "2.jpg"] }], servers: [["4", null, null, 0, "m4", "L8", 0]] };
  const a = install(titles);
  await run();
  let f = json(a.kino, "facets");
  assert.deepEqual(f["k:m"], [["1"], ["4", "2"]]);
  assert.deepEqual(f[`y:m:${Y}`], [["1"], []]);
  assert.deepEqual(f["y:m:older"], [[], ["4"]]);
  assert.deepEqual(f["l:m:L"], [["1"], []]);
  assert.deepEqual(f["l:m:E"], [[], ["2"]]);
  assert.deepEqual(f["l:s:L"], [["3"], []]);
  assert.deepEqual(json(a.kino, "gnames"), [15, 10, 13]);
  const b = install(titles, { chunk });
  await run();
  f = json(b.kino, "facets");
  assert.deepEqual(f["k:m"], [["2", "1"], []]);
  assert.deepEqual(f[`y:m:${Y}`], [["2", "1"], []]);
  assert.equal(f["y:m:2000s"], undefined);
  assert.equal(f["y:m:older"], undefined, "title 4 left with its last server");
  assert.deepEqual(f["l:m:E"], [["2"], []]);
  const c = install(titles);
  await run({ key, batch: 1, batches: 1 });
  assert.equal(c.kino.storage.get("facets"), a.kino.storage.get("facets"), "same whatever the step size");
});

test("buildLists gives what sync stores for the same titles", () => {
  const now = Date.UTC(2026, 11, 18);
  const v = buildLists([["3", "m", [10], 1, 2026, "LE"], ["9", "s", [1, 10], 0, 2019, "S"], ["5", "m", [10], 0, 2026, ""]], now);
  assert.deepEqual(v.recentM, ["5", "3"]);
  assert.deepEqual(v.recentS, ["9"]);
  assert.deepEqual(v.genres, { 1: ["9"], 10: ["9", "5", "3"] });
  assert.deepEqual(v.buckets["m/10"], [["3"], ["5"]]);
  assert.deepEqual(v.facets["y:m:2026"], [["3"], ["5"]]);
  assert.deepEqual(v.cats, { m: 2, s: 1, 1: 1 });
  assert.deepEqual(v.gnames, [10]);
  assert.equal(v.titles, 3);
});

/** The lists with rows applied title by title, sorting everything again: what applyRows has to equal. */
function byHand(v, rows) {
  const L = emptyLists();
  const two = (o) => new Map(Object.entries(o).map(([key, b]) => [key, { o: new Set(b[0]), r: new Set(b[1]) }]));
  L.M = new Set(v.recentM); L.S = new Set(v.recentS); L.B = two(v.buckets); L.F = two(v.facets);
  L.G = new Map(Object.entries(v.genres).map(([n, ids]) => [n, new Set(ids)]));
  for (const [i, ...t] of rows) {
    const id = String(i);
    for (const s of [L.M, L.S, ...L.G.values(), ...[...L.B.values(), ...L.F.values()].flatMap((b) => [b.o, b.r])]) s.delete(id);
    if (t.length) addTo(L, id, ...t);
  }
  for (const m of [L.B, L.F]) for (const [key, b] of m) if (!b.o.size && !b.r.size) m.delete(key);
  for (const [n, s] of L.G) if (!s.size) L.G.delete(n);
  return listValues(L);
}

test("applyRows: the same lists as taking every title out, putting it back and sorting it all, for chunks at random", () => {
  let seed = 11;
  const rnd = (n) => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return Math.floor((seed / 2 ** 32) * n); };
  const row = (i) => [String(i), rnd(3) ? "m" : "s", [...(rnd(2) ? [1 + rnd(5)] : []), ...(rnd(9) ? [10 + rnd(20), 10 + rnd(20)] : [])], rnd(2), rnd(8) ? 1975 + rnd(52) : 0, ["L", "LE", "S", ""][rnd(4)]];
  let v = buildLists(Array.from({ length: 5000 }, (_, i) => row(i + 1)));
  for (let c = 0; c < 6; c++) {
    // new and known titles, some twice, some gone, one that never was
    const rows = Array.from({ length: 300 }, () => (rnd(6) ? row(1 + rnd(5600)) : [String(1 + rnd(5600))]));
    const want = byHand(v, rows), got = applyRows(v, rows);
    assert.deepEqual(got, want, "chunk " + c);
    v = got;
  }
  // the last titles of a genre leave: its lists go with them
  const few = buildLists([["1", "m", [15], 1, 2020, "L"], ["2", "s", [16], 1, 2021, "E"]]);
  assert.deepEqual(applyRows(few, [["1"], "not a row"]), buildLists([["2", "s", [16], 1, 2021, "E"]]));
  assert.deepEqual(applyRows({}, [["2", "s", [16], 1, 2021, "E"]]), buildLists([["2", "s", [16], 1, 2021, "E"]]), "lists that cannot be read start empty");
});
