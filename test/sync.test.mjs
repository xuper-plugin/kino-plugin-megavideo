// Keeping the catalog up to date (README "How the plugin keeps it") against a fake release served through the kit's fetch.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createCipheriv, createHash, randomBytes } from "node:crypto";
import { gzipSync } from "node:zlib";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createKino } from "../sdk/kino-shim.mjs";
import { step, ensureFresh, status, markRefreshDue } from "../src/catalog/sync.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(readFileSync(join(root, "kino-plugin.json"), "utf8"));
import { KEY, key, REL, release } from "./helpers.mjs";
const SMALL = { key, batch: 2, batches: 1, backoffMs: 0 }; // two records per step, so a part takes several steps; a failed file is tried again at once

const PRE = [["https://cdn.a.test/", "cdn.a.test", null], ["https://cdn.b.test/v/", "cdn.b.test", "https://ref.test/"]];
const IMG = ["https://img.test/p/"];
function title(i) {
  const g = i % 2 ? [15] : [10];
  return i % 2
    ? { i: String(i), k: "m", t: `Película ${i}`, y: 2000 + i, g, p: [0, `${i}.jpg`], s: [[0, `m${i}a.m3u8`, "L8"], [1, `m${i}b.mp4`, "E4", 900 + i]] }
    : { i: String(i), k: "s", t: `Serie ${i}`, y: 2000 + i, g, p: [0, `${i}.jpg`], e: [[1, 2, [[0, `s${i}e2.m3u8`, "S4"]]], [1, 1, [[0, `s${i}e1.m3u8`, "L8"]]]] };
}
const meta = (i) => { const { s, e, ...m } = title(i); return m; };
const ids = (a, b) => Array.from({ length: b - a + 1 }, (_, n) => a + n);
const partDoc = (base, part, parts, seq, list) => ({ v: 1, type: "base", base, part, parts, seq, pre: PRE, img: IMG, titles: list.map(title) });

/** Base 1 (seq 10, titles 1..12 in 2 parts), a chunk 9..15 and another 16..17, published as schema 3. */
function published() {
  const rel = release();
  const p0 = rel.put("base-1-part-00.json.gz.enc", partDoc(1, 0, 2, 10, ids(1, 6)), { titles: 6 });
  const p1 = rel.put("base-1-part-01.json.gz.enc", partDoc(1, 1, 2, 10, ids(7, 12)), { titles: 6 });
  const c1 = rel.put("chunk-1-9-15.json.gz.enc", {
    v: 1, type: "chunk", n: 1, from: 9, to: 15, pre: PRE, img: IMG,
    titles: [meta(1), meta(2), meta(3), { ...meta(5), g: [13] }, { i: "13", k: "m", t: "Película 13", y: 2013, g: [10], p: [0, "13.jpg"] }],
    servers: [
      ["1", null, null, 0, "m1a.m3u8", "L8", 0],
      ["2", 1, 3, 0, "s2e3.m3u8", "L8", 1],
      ["3", null, null, 0, "m3a.m3u8", "L8", 0], ["3", null, null, 1, "m3b.mp4", "E4", 0],
      ["13", null, null, 0, "m13.m3u8", "L8", 1, 1500],
    ],
  }, { n: 1, from: 9, to: 15, sealed: true });
  const c2 = rel.put("chunk-2-16-17.json.gz.enc", {
    v: 1, type: "chunk", n: 2, from: 16, to: 17, pre: PRE, img: IMG, titles: [meta(7)], servers: [["7", null, null, 0, "m7c.m3u8", "L4", 1]],
  }, { n: 2, from: 16, to: 17, sealed: false });
  rel.setIndex({ schema: 1, cipher: "aes-256-gcm", head: 17, at: "2026-12-01T00:00:00Z", base: { id: 1, seq: 10, parts: [p0, p1] }, chunks: [c1, c2], oldest: 9 });
  const v3 = rel.v3; // the names the schema-3 files were published under
  return { rel, p0, p1, c1, c2, names: { lists: v3.lists.name, p0: v3.base.parts[0].name, p1: v3.base.parts[1].name, c1: v3.chunks[0].name, c2: v3.chunks[1].name } };
}

let dir;
function kinoFor(rel, storageFile = join(dir, `storage-${randomBytes(4).toString("hex")}.json`), catalog) {
  const { kino } = createKino(manifest, { fetchImpl: rel.fetchImpl, storageFile });
  globalThis.kino = catalog ? { ...kino, catalog } : kino;
  return globalThis.kino;
}

async function untilDone(opts = SMALL, max = 300) {
  let n = 0;
  for (;;) {
    const r = await step(opts);
    n++;
    assert.ok(r.progress >= 0 && r.progress <= 1, "progress " + r.progress);
    assert.equal(typeof r.label, "string");
    if (r.done) return n;
    assert.ok(n < max, "step never finished");
  }
}

async function dump(k) {
  const out = [];
  for (let offset = 0; ; offset += 100) {
    const p = await k.catalog.search({ limit: 100, offset, order: "oldest" });
    out.push(...p.items);
    if (!p.items.length || out.length >= p.total) break;
  }
  return out.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}
const json = (k, name) => JSON.parse(k.storage.get(name));
const cursorOf = (k) => Number(String(k.storage.get("importCursor") || "").split(":")[1] || 0); // "<sha>:<records done>"
const lists = (k) => ({ m: json(k, "recentM"), s: json(k, "recentS"), g: json(k, "genres") });
const servers = async (k, id) => (await k.catalog.get([id]))[0]?.data;

test.before(() => { dir = mkdtempSync(join(tmpdir(), "mv-sync-")); });
test.after(() => { delete globalThis.kino; rmSync(dir, { recursive: true, force: true }); });

test("a new install reaches done in steps: the lists, the parts, the chunks; only t: records stored; seq = head", async () => {
  const { rel, names: n } = published();
  const k = kinoFor(rel);
  assert.deepEqual(status(), { ready: false, importing: false, cursor: 0, total: 0, titles: 0, noSpace: false, usable: false, inPlace: false });
  const first = await step(SMALL);
  assert.equal(first.done, false);
  const s1 = status();
  assert.equal(s1.importing, true);
  assert.equal(s1.ready, false);
  assert.equal(s1.usable, false, "the lists are in, part 1 is not");
  assert.equal(s1.total, 12);
  assert.equal(s1.cursor, 0); // the first step: the lists, and the first part downloaded and kept
  assert.equal(json(k, "recentM").length + json(k, "recentS").length, 12, "the lists came whole");
  assert.deepEqual(rel.fetches, { "index-v3.json": 1, [n.lists]: 1, [n.p0]: 1 });
  assert.equal(await k.catalog.count(), 0);
  const steps = 1 + (await untilDone());
  assert.ok(steps >= 8, "a part takes several steps: " + steps);
  assert.equal(k.storage.get("seq"), "17");
  assert.equal(k.storage.get("baseId"), "1");
  assert.equal(k.storage.get("schema"), "3");
  assert.deepEqual(rel.fetches, { "index-v3.json": 1, [n.lists]: 1, [n.p0]: 1, [n.p1]: 1, [n.c1]: 1, [n.c2]: 1 });
  assert.deepEqual(status(), { ready: true, importing: false, cursor: 0, total: 0, titles: 12, noSpace: false, usable: true, inPlace: false });

  const all = await dump(k);
  assert.ok(all.every((x) => x.id.startsWith("t:")), "no link block is stored: " + all.map((x) => x.id).filter((i) => !i.startsWith("t:")));
  const titles = all.filter((x) => /^t:[^:]+$/.test(x.id)).map((x) => x.id.slice(2)).sort((a, b) => a - b);
  assert.deepEqual(titles, ["1", "2", "4", "5", "6", "7", "8", "9", "10", "11", "12", "13"]);
  const t2 = await servers(k, "t:2");
  assert.equal(t2.e, "1.1,1.2,1.3");
  assert.equal(t2.eb, 1);
  assert.equal(t2.sv, 15, "its version is the chunk's");
  assert.deepEqual((await servers(k, "t:5")).g, [13]);
  assert.equal((await servers(k, "t:13")).vb, 1);
  assert.equal((await servers(k, "t:12")).p, "https://img.test/p/12.jpg");
  assert.deepEqual(lists(k), {
    m: ["13", "11", "9", "7", "5", "1"],
    s: ["12", "10", "8", "6", "4", "2"],
    g: { 10: ["13", "12", "10", "8", "6", "4", "2"], 15: ["11", "9", "7", "1"], 13: ["5"] },
  });
  assert.equal((await step(SMALL)).done, true);
  assert.deepEqual(rel.fetches, { "index-v3.json": 1, [n.lists]: 1, [n.p0]: 1, [n.p1]: 1, [n.c1]: 1, [n.c2]: 1 });
});

async function reference() {
  const { rel } = published();
  const k = kinoFor(rel);
  await untilDone({ key });
  return { all: await dump(k), lists: lists(k) };
}

test("cut halfway through part 2, a new kino on the same storage ends the same, without duplicates or downloading the files again", async () => {
  const ref = await reference();
  const { rel, names: n } = published();
  const file = join(dir, "resume.json");
  const a = kinoFor(rel, file);
  for (let i = 0; !(a.storage.get("importPart") === "2" && /:2$/.test(a.storage.get("importCursor") || "")); i++) {
    assert.ok(i < 50);
    assert.equal((await step(SMALL)).done, false);
  }
  assert.equal(status().cursor, 6, "part 1 is in, part 2 is at its second record");
  rel.reset();
  const b = kinoFor(rel, file, a.catalog);
  assert.equal(status().importing, true);
  await untilDone();
  assert.equal(rel.fetches[n.p1], undefined);
  assert.equal(rel.fetches[n.p0], undefined);
  assert.equal(rel.fetches[n.lists], undefined);
  assert.equal(rel.fetches["index-v3.json"], undefined);
  assert.deepEqual(await dump(b), ref.all);
  assert.deepEqual(lists(b), ref.lists);
  assert.equal(await b.catalog.count(), ref.all.length);
});

test("a new chunk: only it is downloaded, the base never again; changes up to seq are skipped", async () => {
  const { rel, c1, c2 } = published();
  const k = kinoFor(rel);
  await untilDone();
  const c3 = rel.put("chunk-3-18-19.json.gz.enc", {
    v: 1, type: "chunk", n: 3, from: 18, to: 19, pre: PRE, img: IMG, titles: [meta(9)], servers: [["9", null, null, 0, "m9a.m3u8", "L8", 0]],
  }, { n: 3, from: 18, to: 19, sealed: false });
  rel.setIndex({ ...rel.index, head: 19, chunks: [c1, { ...c2, sealed: true }, c3] });
  rel.reset();
  await ensureFresh({ force: true });
  await untilDone();
  assert.deepEqual(rel.fetches, { "index-v3.json": 1, [rel.v3.chunks[2].name]: 1 });
  assert.equal(k.storage.get("seq"), "19");
  assert.equal((await servers(k, "t:9")).sv, 19, "the title's new version");
  assert.equal(k.storage.get("baseId"), "1");
});

test("too far behind (oldest > seq + 1): the current base is imported over the catalog, not cleared", async () => {
  const { rel } = published();
  const k = kinoFor(rel);
  await untilDone();
  await k.catalog.upsert([{ id: "x:junk", title: "junk", sort: 0, data: null }]);
  const q0 = rel.put("base-2-part-00.json.gz.enc", partDoc(2, 0, 1, 40, ids(20, 23)), { titles: 4 });
  const c4 = rel.put("chunk-4-41-42.json.gz.enc", {
    v: 1, type: "chunk", n: 4, from: 41, to: 42, pre: PRE, img: IMG, titles: [meta(21)], servers: [["21", null, null, 0, "m21c.m3u8", "L8", 1]],
  }, { n: 4, from: 41, to: 42, sealed: false });
  rel.setIndex({ schema: 1, cipher: "aes-256-gcm", head: 42, base: { id: 2, seq: 40, parts: [q0] }, chunks: [c4], oldest: 30 });
  const v3 = rel.v3;
  rel.reset();
  await ensureFresh({ force: true });
  assert.equal((await step(SMALL)).done, false);
  assert.deepEqual((await k.catalog.get(["x:junk", "t:1"])).map((x) => x.id).sort(), ["t:1", "x:junk"], "nothing cleared");
  await untilDone();
  assert.deepEqual((await k.catalog.get(["x:junk", "t:1"])).map((x) => x.id), ["x:junk"], "the title that left loses its t:; the rest stays");
  assert.deepEqual(rel.fetches, { "index-v3.json": 1, [v3.lists.name]: 1, [v3.base.parts[0].name]: 1, [v3.chunks[0].name]: 1 });
  assert.equal(k.storage.get("baseId"), "2");
  assert.equal(k.storage.get("seq"), "42");
  const titles = (await dump(k)).filter((x) => /^t:[^:]+$/.test(x.id)).map((x) => x.id).sort();
  assert.deepEqual(titles, ["t:20", "t:21", "t:22", "t:23"]);
  assert.deepEqual(lists(k), { m: ["23", "21"], s: ["22", "20"], g: { 10: ["22", "20"], 15: ["23", "21"] } });
});

test("an install of another schema (an older plugin's) is imported over, the same way", async () => {
  const ref = await reference();
  const { rel, names: n } = published();
  const k = kinoFor(rel);
  await untilDone();
  await k.catalog.upsert([{ id: "x:junk", title: "junk", sort: 0, data: null }]);
  k.storage.set("schema", "2");
  rel.reset();
  await ensureFresh({ force: true });
  await untilDone();
  assert.deepEqual(rel.fetches, { "index-v3.json": 1, [n.lists]: 1, [n.p0]: 1, [n.p1]: 1, [n.c1]: 1, [n.c2]: 1 });
  assert.equal(k.storage.get("schema"), "3");
  assert.deepEqual((await dump(k)).filter((x) => x.id !== "x:junk"), ref.all);
  assert.equal((await k.catalog.get(["x:junk"])).length, 1, "not cleared");
  assert.deepEqual(lists(k), ref.lists);
});

test("a chunk with a wrong sha256 is not applied; the next step downloads it again", async () => {
  const { rel, c1, c2 } = published();
  const k = kinoFor(rel);
  await untilDone();
  const c3 = rel.put("chunk-3-18-19.json.gz.enc", {
    v: 1, type: "chunk", n: 3, from: 18, to: 19, pre: PRE, img: IMG, titles: [meta(9)], servers: [["9", null, null, 0, "m9a.m3u8", "L8", 0]],
  }, { n: 3, from: 18, to: 19, sealed: false });
  rel.setIndex({ ...rel.index, head: 19, chunks: [c1, c2, c3] });
  const name3 = rel.v3.chunks[2].name;
  rel.tamper.add(name3);
  await ensureFresh({ force: true });
  rel.reset();
  await assert.rejects(step(SMALL), (e) => e.code === "bad_hash");
  assert.equal(k.storage.get("seq"), "17");
  assert.equal((await servers(k, "t:9")).sv, 1, "not applied");
  assert.equal(k.storage.get("refreshDue"), "1", "wrong on both hosts: the index is owed a read");
  rel.tamper.delete(name3);
  await untilDone();
  assert.equal(rel.fetches[name3], 4, "the three hosts the first time, the next one the second");
  assert.equal(k.storage.get("seq"), "19");
  assert.equal((await servers(k, "t:9")).sv, 19);
});

test("behind with a newer base out: keeps applying chunks, never downloads the new base", async () => {
  const { rel, c1, c2 } = published();
  const k = kinoFor(rel);
  await untilDone();
  const q0 = rel.put("base-2-part-00.json.gz.enc", partDoc(2, 0, 1, 18, ids(1, 12)), { titles: 12 });
  const c3 = rel.put("chunk-3-18-19.json.gz.enc", {
    v: 1, type: "chunk", n: 3, from: 18, to: 19, pre: PRE, img: IMG, titles: [meta(9)], servers: [["9", null, null, 0, "m9a.m3u8", "L8", 0]],
  }, { n: 3, from: 18, to: 19, sealed: false });
  rel.setIndex({ schema: 1, cipher: "aes-256-gcm", head: 19, base: { id: 2, seq: 18, parts: [q0] }, chunks: [c1, { ...c2, sealed: true }, c3], oldest: 9 });
  const name3 = rel.v3.chunks[2].name;
  rel.reset();
  await ensureFresh({ force: true });
  await untilDone();
  assert.deepEqual(rel.fetches, { "index-v3.json": 1, [name3]: 1 });
  assert.equal(k.storage.get("baseId"), "1");
  assert.equal(k.storage.get("seq"), "19");
});

test("a release whose oldest change is past its own base (oldest > base.seq + 1) installs once, never in a loop", async () => {
  const rel = release();
  const p0 = rel.put("base-1-part-00.json.gz.enc", partDoc(1, 0, 1, 10, ids(1, 4)), { titles: 4 });
  const c = rel.put("chunk-5-20-22.json.gz.enc", {
    v: 1, type: "chunk", n: 5, from: 20, to: 22, pre: PRE, img: IMG, titles: [meta(1)], servers: [["1", null, null, 0, "m1c.m3u8", "L8", 1]],
  }, { n: 5, from: 20, to: 22, sealed: true });
  rel.setIndex({ schema: 1, cipher: "aes-256-gcm", head: 22, base: { id: 1, seq: 10, parts: [p0] }, chunks: [c], oldest: 20 });
  const k = kinoFor(rel);
  const v3 = rel.v3;
  await untilDone(SMALL, 40);
  assert.equal(k.storage.get("seq"), "22");
  assert.equal((await step(SMALL)).done, true);
  assert.deepEqual(rel.fetches, { "index-v3.json": 1, [v3.lists.name]: 1, [v3.base.parts[0].name]: 1, [v3.chunks[0].name]: 1 });
  assert.equal((await servers(k, "t:1")).sv, 22);
});

/** Base 1 (seq 10) with a series of 75 servers on 1.1 and ten more titles; a chunk that moves servers across blocks. */
function bigChunk() {
  const rel = release();
  const long = (n) => `${"r".repeat(40)}-${n}.m3u8`;
  const big = { i: "50", k: "s", t: "Serie 50", y: 2050, g: [15], e: [[1, 1, Array.from({ length: 75 }, (_, n) => [0, long(n), "L8"])], [1, 2, [[0, "s50e2.m3u8", "L8"]]]] };
  const p0 = rel.put("base-1-part-00.json.gz.enc", { ...partDoc(1, 0, 1, 10, ids(51, 60)), titles: [big, ...ids(51, 60).map(title)] }, { titles: 11 });
  const index = { schema: 1, cipher: "aes-256-gcm", head: 10, base: { id: 1, seq: 10, parts: [p0] }, chunks: [], oldest: 1 };
  rel.setIndex(index);
  const c = rel.put("chunk-1-11-12.json.gz.enc", {
    v: 1, type: "chunk", n: 1, from: 11, to: 12, pre: PRE, img: IMG,
    titles: [{ i: "50", k: "s", t: "Serie 50", y: 2050, g: [15] }, ...ids(51, 60).map(meta), { i: "61", k: "s", t: "Serie 61", y: 2061, g: [15] }],
    servers: [
      ...Array.from({ length: 10 }, (_, n) => ["50", 1, 1, 0, `new-${n}.m3u8`, "E8", 1]),
      ...ids(51, 60).filter((i) => i % 2).map((i) => [String(i), null, null, 0, `m${i}c.m3u8`, "L4", 1]),
      ["52", 1, 1, 0, "s52e1.m3u8", "L8", 0], ["52", 1, 2, 0, "s52e2.m3u8", "S4", 0],
      ["54", 1, 3, 0, "s54e3.m3u8", "L8", 1],
      ["61", 2, 1, 0, "s61.m3u8", "L8", 1],
    ],
  }, { n: 1, from: 11, to: 12, sealed: true });
  return { rel, publish: () => rel.setIndex({ ...index, head: 12, chunks: [c] }) };
}

/** kino.catalog that counts upsert/remove calls and fails the `at`-th one, before or after it is done (a cut). */
function cutting(real, at, after) {
  let n = 0;
  const wrap = (op) => async (x) => {
    n++;
    if (n === at && !after) throw Object.assign(new Error("cut"), { code: "cut" });
    const r = await real[op](x);
    if (n === at && after) throw Object.assign(new Error("cut"), { code: "cut" });
    return r;
  };
  return { ...real, upsert: wrap("upsert"), remove: wrap("remove"), calls: () => n };
}

const CHUNK = { key, batch: 3, batches: 100 };

test("a chunk is applied in bounded steps of records", async () => {
  const { rel, publish } = bigChunk();
  const k = kinoFor(rel);
  await untilDone({ key });
  publish();
  await ensureFresh({ force: true });
  assert.equal((await step({ key, batch: 3, batches: 1 })).done, false); // the download step
  assert.equal((await step({ key, batch: 3, batches: 1 })).done, false);
  assert.equal(k.storage.get("seq"), "10");
  assert.equal(cursorOf(k), 3);
  await untilDone({ key, batch: 3, batches: 1 });
  assert.equal(k.storage.get("seq"), "12");
  assert.equal(k.storage.get("importCursor"), null);
});

test("a cut anywhere while a chunk is written: the next steps end with the same catalog and lists as a clean apply", async () => {
  const clean = bigChunk();
  const ck = kinoFor(clean.rel);
  await untilDone({ key });
  clean.publish();
  await ensureFresh({ force: true });
  const counter = cutting(ck.catalog, Infinity, false);
  globalThis.kino = { ...ck, catalog: counter };
  await untilDone(CHUNK);
  const calls = counter.calls();
  assert.ok(calls >= 5, "calls " + calls);
  const want = await dump(ck);
  const wantLists = lists(ck);
  assert.ok(want.some((x) => x.id === "t:61"), "the chunk's new title is in");
  for (const after of [false, true]) {
    for (let at = 1; at <= calls; at++) {
      const { rel, publish } = bigChunk();
      const k = kinoFor(rel);
      await untilDone({ key });
      publish();
      await ensureFresh({ force: true });
      globalThis.kino = { ...k, catalog: cutting(k.catalog, at, after) };
      await assert.rejects(untilDone(CHUNK), (e) => e.code === "cut");
      globalThis.kino = k;
      await untilDone(CHUNK);
      assert.deepEqual(await dump(k), want, `cut ${after ? "after" : "before"} call ${at}`);
      assert.deepEqual(lists(k), wantLists);
    }
  }
});

test("ensureFresh reads the index when its time comes (12 h without a server clock), unless forced", async () => {
  const { rel } = published();
  kinoFor(rel);
  await ensureFresh({ home: false });
  await ensureFresh({ home: false });
  assert.deepEqual(rel.fetches, { "index-v3.json": 1 });
  await ensureFresh({ force: true });
  assert.deepEqual(rel.fetches, { "index-v3.json": 2 });
  await ensureFresh(); // the screen's read too: the curated rows do not make it more frequent
  assert.deepEqual(rel.fetches, { "index-v3.json": 2 }, "just read");
  const real = Date.now;
  Date.now = () => real() + 11 * 3600e3;
  try { await ensureFresh({ home: false }); } finally { Date.now = real; }
  assert.deepEqual(rel.fetches, { "index-v3.json": 2 });
  Date.now = () => real() + 13 * 3600e3; // 12 h and at most 30 minutes more
  try { await ensureFresh({ home: false }); } finally { Date.now = real; }
  assert.deepEqual(rel.fetches, { "index-v3.json": 3 });
  await step(SMALL);
  assert.equal(rel.fetches["index-v3.json"], 3);
});

// ---- the step's budget starts with the step; a step cut anywhere keeps its finished groups ----

/** The clock runs when the file is opened (decrypted): `ms` per opening, and 600 ms per upsert. Returns a restore function. */
function slowOpen(k, ms) {
  const real = Date.now;
  let extra = 0;
  Date.now = () => real() + extra;
  const decrypt = k.crypto.decrypt.bind(k.crypto);
  globalThis.kino = {
    ...k,
    crypto: { ...k.crypto, decrypt: (...a) => { extra += ms; return decrypt(...a); } },
    catalog: { ...k.catalog, upsert: (...a) => { extra += 600; return k.catalog.upsert(...a); } },
  };
  return () => { Date.now = real; };
}

test("a slow open counts in the step's budget: the step stops after one group and the import still advances", async () => {
  const { rel } = published();
  const k = kinoFor(rel);
  const restore = slowOpen(k, 9500);
  try {
    const o = { key, batch: 2 }; // time budget only (batches default)
    await step(o); // the index and the first part's download
    let stepsOpen = 0;
    for (let n = 0; n < 300 && status().importing; n++) {
      await step(o);
      if (!status().importing) break;
      if (Number(k.storage.get("importPart") || 0) === 0) assert.ok(Number(k.storage.get("importCursor")) < 6, "part 0 not imported in one step");
      stepsOpen++;
    }
    assert.ok(stepsOpen > 3, "several steps (one group each), got " + stepsOpen);
    assert.equal(status().ready, true);
    assert.equal(status().titles, 12);
  } finally { restore(); }
});

/** A catalog whose 2nd upsert throws (as a step killed there): what the first group wrote must be kept. */
function dyingCatalog(k, from) {
  let n = 0;
  return { ...k.catalog, upsert: async (...a) => { if (++n >= from) throw Object.assign(new Error("killed"), { code: "killed" }); return k.catalog.upsert(...a); } };
}

test("a step killed after its first group keeps it: the base import cursor is saved per group", async () => {
  const { rel } = published();
  const k = kinoFor(rel);
  await step({ key, batch: 3 }); // the lists, and part 0 downloaded
  const dying = dyingCatalog(k, 2);
  globalThis.kino = { ...k, catalog: dying };
  await assert.rejects(step({ key, batch: 3 }), (e) => e.code === "killed");
  assert.equal(cursorOf(k), 3, "cursor kept");
  globalThis.kino = k;
  await untilDone({ key, batch: 3 });
  assert.equal(status().ready, true);
});

test("a step killed after its first group keeps it: the chunk cursor is saved per group", async () => {
  const { rel, publish } = bigChunk();
  const k = kinoFor(rel);
  await untilDone({ key });
  publish();
  await ensureFresh({ force: true });
  await step({ key, batch: 3, batches: 100 }); // downloads the chunk
  globalThis.kino = { ...k, catalog: dyingCatalog(k, 2) };
  await assert.rejects(step({ key, batch: 3, batches: 100 }), (e) => e.code === "killed");
  assert.equal(cursorOf(k), 3, "chunk cursor kept");
  globalThis.kino = k;
  await untilDone({ key, batch: 3, batches: 100 });
  assert.equal(k.storage.get("seq"), "12");
});

// ---- the lists are not rewritten after every group ----

/** The import cursor left by a step killed on the `from`th upsert; `tick` ms of fake time pass per upsert. */
async function cursorAfterKill(from, tick) {
  const { rel } = published();
  const k = kinoFor(rel);
  await step({ key, batch: 1 }); // the lists, and part 0 downloaded
  const real = Date.now;
  let extra = 0;
  Date.now = () => real() + extra;
  let n = 0;
  globalThis.kino = { ...k, catalog: { ...k.catalog, upsert: async (...a) => {
    if (++n >= from) throw Object.assign(new Error("killed"), { code: "killed" });
    extra += tick;
    return k.catalog.upsert(...a);
  } } };
  try { await assert.rejects(step({ key, batch: 1 }), (e) => e.code === "killed"); } finally { Date.now = real; }
  return { cursor: cursorOf(k) };
}

test("the cursor is saved after the first group, then every ~2 s, never after each group", async () => {
  const early = await cursorAfterKill(2, 0);
  const quick = await cursorAfterKill(4, 0); // 3 groups done, no time passed: only the first was saved
  assert.ok(early.cursor > 0);
  assert.equal(quick.cursor, early.cursor);
  const slow = await cursorAfterKill(4, 2500); // 2.5 s per group: each group is saved
  assert.ok(slow.cursor > quick.cursor, "saved as time passes");
});

// ---- final fix wave: budgets, refreshDue, failures that keep progress, labels, low space, cut + grown chunk ----

test("step({ budgetMs }) ends the step sooner (the screen's catch-up asks 3 s)", async () => {
  const { rel } = published();
  const k = kinoFor(rel);
  await step({ key, batch: 1 }); // the index, the lists and part 0's download
  const restore = slowOpen(k, 0); // 600 ms per upsert call
  try {
    await step({ key, batch: 1, budgetMs: 3000 });
    const short = cursorOf(k);
    assert.ok(short >= 1 && short <= 5, "a 3 s step: a few groups, got " + short);
    k.storage.set("importCursor", "0");
    await step({ key, batch: 1, budgetMs: 999999 }); // never more than the step's own 10 s
    const long = k.storage.get("importPart") === "2" ? 6 : cursorOf(k);
    assert.ok(long > short, `10 s does more than 3 s (${long} > ${short})`);
  } finally { restore(); }
});

test("a file download gets its host's share of the time left of the step (17 s from its start), so the other host still has time", async () => {
  const { rel } = published();
  const k = kinoFor(rel);
  const real = Date.now;
  let extra = 0;
  Date.now = () => real() + extra;
  const asked = [];
  globalThis.kino = { ...k, fetch: async (url, o) => {
    const name = String(url).split("/").pop(); asked.push([name, o.timeoutMs]); if (name === "index-v3.json") extra += 8000; return k.fetch(url, o); } };
  try { await step(SMALL); } finally { Date.now = real; }
  assert.deepEqual(asked[0], ["index-v3.json", 2666], "a third of 8 s for the first host");
  assert.ok(asked[1][1] <= 3500 && asked[1][1] >= 3000, "the lists get a third of what is left (9 s): " + asked[1][1]);
});

test("markRefreshDue: the next ensureFresh and the next step read the index again, once", async () => {
  const { rel } = published();
  const k = kinoFor(rel);
  await untilDone();
  rel.reset();
  markRefreshDue();
  await ensureFresh(); // the index is not due (read minutes ago), but a refresh is
  assert.equal(rel.fetches["index-v3.json"], 1);
  assert.equal(k.storage.get("refreshDue"), null);
  await ensureFresh();
  assert.equal(rel.fetches["index-v3.json"], 1);
  markRefreshDue();
  await step(SMALL);
  assert.equal(rel.fetches["index-v3.json"], 2);
  assert.equal(k.storage.get("refreshDue"), null);
});

test("ensureFresh offline: no throw, the stored index and its next read stay; a refresh due stays due", async () => {
  const { rel } = published();
  const k = kinoFor(rel);
  await ensureFresh();
  const ix = k.storage.get("index"), at = k.storage.get("nextRead");
  globalThis.kino = { ...k, fetch: async () => { throw Object.assign(new Error("offline"), { code: "network" }); } };
  markRefreshDue();
  assert.equal(await ensureFresh({ force: true }), false);
  assert.equal(k.storage.get("index"), ix);
  assert.equal(k.storage.get("nextRead"), at);
  assert.equal(k.storage.get("refreshDue"), "1");
});

test("a download that fails (server error or offline) keeps the index and the progress; a 404 on every host marks the index owed", async () => {
  const { rel, names } = published();
  const k = kinoFor(rel);
  await step(SMALL); // index, the lists, part 0 kept
  const online = k.fetch;
  globalThis.kino = { ...k, fetch: async () => { throw Object.assign(new Error("offline"), { code: "network" }); } };
  for (let n = 0; n < 20 && Number(k.storage.get("importPart") || 0) < 2; n++) await step(SMALL); // part 0 imported offline
  assert.equal(k.storage.get("importPart"), "2");
  await assert.rejects(step(SMALL), (e) => e.code === "network"); // part 1 cannot be downloaded
  assert.ok(k.storage.get("index"), "the index stays (offline)");
  assert.equal(k.storage.get("refreshDue"), null);
  globalThis.kino = { ...k, fetch: async () => new Response("busy", { status: 503 }) };
  await assert.rejects(step(SMALL), (e) => e.code === "download_failed");
  assert.ok(k.storage.get("index"), "the index stays (server error)");
  assert.equal(k.storage.get("refreshDue"), null);
  const asked = [];
  globalThis.kino = { ...k, fetch: async (u, o) => { asked.push(String(u)); return String(u).endsWith(names.p1) ? new Response("gone", { status: 404 }) : online(u, o); } };
  await assert.rejects(step(SMALL), (e) => e.code === "download_failed" && e.status === 404);
  assert.equal(asked.filter((u) => u.endsWith(names.p1)).length, 3, "every host asked");
  assert.ok(k.storage.get("index"), "the index is kept");
  assert.equal(k.storage.get("refreshDue"), "1", "and read again");
  assert.equal(k.storage.get("importPart"), "2", "the import's progress is kept");
});

test("the label says which part is downloaded next: \"Descargando parte k de n\"", async () => {
  const { rel } = published();
  kinoFor(rel);
  const labels = [];
  for (let n = 0; n < 40 && !status().ready; n++) labels.push((await step({ key, batch: 500 })).label);
  assert.ok(labels.includes("Descargando parte 2 de 2"), labels.join(" | "));
  assert.ok(labels.some((l) => /^Importando el catálogo: \d+ de 12 títulos$/.test(l)));
  const rel2 = published().rel;
  globalThis.kino = createKino(manifest, { fetchImpl: rel2.fetchImpl, storageFile: join(dir, "en-" + randomBytes(4).toString("hex") + ".json"), lang: "en-US" }).kino;
  const en = [];
  for (let n = 0; n < 40 && !status().ready; n++) en.push((await step({ key, batch: 500 })).label);
  assert.ok(en.includes("Downloading part 2 of 2"), en.join(" | "));
});

test("low free space (catalogLarge needs 500 MiB): the step fails as no_space and status says so until a step works", async () => {
  const { rel } = published();
  let free = 0;
  const { kino: k } = createKino(manifest, { fetchImpl: rel.fetchImpl, storageFile: join(dir, "nospace-" + randomBytes(4).toString("hex") + ".json"), catalogFreeBytes: () => free });
  globalThis.kino = k;
  await step(SMALL); // download only
  await assert.rejects(step(SMALL), (e) => e.code === "no_space");
  assert.equal(status().noSpace, true);
  assert.ok(k.storage.get("index"), "the index stays");
  free = 600 * 1024 * 1024;
  await step(SMALL);
  assert.equal(status().noSpace, false);
});

// The reviewer's shrink case: a chunk that empties most of a big series' blocks and key pages and a movie's blocks.
const longUrl = (n) => `${"r".repeat(40)}-${n}.m3u8`;
function shrink(extraServers = []) {
  const rel = release();
  const eps = [[1, 1, Array.from({ length: 75 }, (_, n) => [0, longUrl(n), "L8"])]];
  for (let e = 2; e <= 400; e++) eps.push([1, e, [[0, `s50e${e}-${"q".repeat(30)}.m3u8`, "L8"]]]);
  const big = { i: "50", k: "s", t: "Serie 50", y: 2050, g: [15], e: eps };
  const mov = { i: "51", k: "m", t: "Peli 51", y: 2051, g: [15], s: Array.from({ length: 60 }, (_, n) => [0, longUrl(1000 + n), "L8"]) };
  const p0 = rel.put("base-1-part-00.json.gz.enc", { ...partDoc(1, 0, 1, 10, []), titles: [big, mov, ...ids(52, 56).map(title)] }, { titles: 7 });
  const index = { schema: 1, cipher: "aes-256-gcm", head: 10, base: { id: 1, seq: 10, parts: [p0] }, chunks: [], oldest: 1 };
  rel.setIndex(index);
  const srv = [
    ...Array.from({ length: 70 }, (_, n) => ["50", 1, 1, 0, longUrl(n), "L8", 0]),
    ...Array.from({ length: 380 }, (_, i) => ["50", 1, i + 2, 0, `s50e${i + 2}-${"q".repeat(30)}.m3u8`, "L8", 0]),
    ...Array.from({ length: 55 }, (_, n) => ["51", null, null, 0, longUrl(1000 + n), "L8", 0]),
    ["53", null, null, 0, "m53c.m3u8", "L4", 1],
    ...extraServers,
  ];
  const mk = (name, list) => rel.put(name, { v: 1, type: "chunk", n: 1, from: 11, to: 12, pre: PRE, img: IMG, titles: [], servers: list }, { n: 1, from: 11, to: 12, sealed: false });
  const c = mk("chunk-1-11-12.json.gz.enc", srv);
  return { rel, publish: (cc = c) => rel.setIndex({ ...index, head: 12, chunks: [cc] }), grow: (more) => mk("chunk-1-11-12b.json.gz.enc", [...srv, ...more]) };
}

test("shrink: a cut anywhere while a chunk empties a series' key pages ends with the clean catalog", async () => {
  const clean = shrink();
  const ck = kinoFor(clean.rel);
  await untilDone({ key });
  clean.publish();
  await ensureFresh({ force: true });
  const counter = cutting(ck.catalog, Infinity, false);
  globalThis.kino = { ...ck, catalog: counter };
  await untilDone(CHUNK);
  const calls = counter.calls();
  globalThis.kino = ck;
  const want = await dump(ck);
  assert.deepEqual(want.filter((x) => /^(e|v|t):5[01](:|$)/.test(x.id)).map((x) => x.id), ["t:50", "t:51"], "the key pages it no longer needs are gone");
  for (const after of [false, true]) for (let at = 1; at <= calls; at++) {
    const { rel, publish } = shrink();
    const k = kinoFor(rel);
    await untilDone({ key });
    publish();
    await ensureFresh({ force: true });
    globalThis.kino = { ...k, catalog: cutting(k.catalog, at, after) };
    await assert.rejects(untilDone(CHUNK), (e) => e.code === "cut");
    globalThis.kino = k;
    await untilDone(CHUNK);
    assert.deepEqual(await dump(k), want, `cut ${after ? "after" : "before"} call ${at}`);
    assert.deepEqual(lists(k), lists(ck));
  }
});

test("shrink: a cut after a write, then the open chunk grows (new sha): it ends with the clean catalog", async () => {
  const more = [["50", 1, 1, 0, "late.m3u8", "L8", 1]];
  const clean = shrink();
  const ck = kinoFor(clean.rel);
  await untilDone({ key });
  clean.publish(clean.grow(more));
  await ensureFresh({ force: true });
  const counter = cutting(ck.catalog, Infinity, false);
  globalThis.kino = { ...ck, catalog: counter };
  await untilDone(CHUNK);
  const calls = counter.calls();
  globalThis.kino = ck;
  const want = await dump(ck);
  for (let at = 1; at <= calls; at++) {
    const s = shrink();
    const k = kinoFor(s.rel);
    await untilDone({ key });
    s.publish();
    await ensureFresh({ force: true });
    globalThis.kino = { ...k, catalog: cutting(k.catalog, at, true) };
    await assert.rejects(untilDone(CHUNK), (e) => e.code === "cut");
    globalThis.kino = k;
    s.publish(s.grow(more));
    await ensureFresh({ force: true });
    await untilDone(CHUNK);
    assert.deepEqual(await dump(k), want, `cut after call ${at}`);
    assert.deepEqual(lists(k), lists(ck));
  }
});

test("only Kino's low-space refusal is no_space: too_large and a full catalog are real failures", async () => {
  const { rel } = published();
  const k = kinoFor(rel);
  await step(SMALL); // download only
  const refuse = (code, message) => { globalThis.kino = { ...k, catalog: { ...k.catalog, upsert: async () => { throw Object.assign(new Error(message), { code }); } } }; };
  refuse("too_large", "kino.catalog.upsert: an item's data is over 4096 bytes");
  await assert.rejects(step(SMALL), (e) => e.code === "too_large");
  refuse("limit", "kino.catalog.upsert: the catalog is full (1000000 items)");
  await assert.rejects(step(SMALL), (e) => e.code === "limit");
  assert.equal(status().noSpace, false);
  refuse("limit", "kino.catalog.upsert: the device is low on free space (catalogLarge needs 500 MiB free)");
  await assert.rejects(step(SMALL), (e) => e.code === "no_space");
  assert.equal(status().noSpace, true);
});

test("noSpace goes when a later step fails for another reason (offline), so setup does not keep saying free up space", async () => {
  const { rel } = published();
  const k = kinoFor(rel);
  await step(SMALL);
  globalThis.kino = { ...k, catalog: { ...k.catalog, upsert: async () => { throw Object.assign(new Error("kino.catalog.upsert: the device is low on free space (catalogLarge needs 500 MiB free)"), { code: "limit" }); } } };
  await assert.rejects(step(SMALL), (e) => e.code === "no_space");
  assert.equal(status().noSpace, true);
  k.storage.remove("index");
  globalThis.kino = { ...k, fetch: async () => { throw Object.assign(new Error("offline"), { code: "network" }); } };
  await assert.rejects(step(SMALL), (e) => e.code === "unavailable");
  assert.equal(status().noSpace, false);
});

test("step({ indexTried }) skips the owed read: the caller (catch-up) just tried the index", async () => {
  const { rel } = published();
  const k = kinoFor(rel);
  await untilDone();
  rel.reset();
  markRefreshDue();
  await step({ ...SMALL, indexTried: true });
  assert.equal(rel.fetches["index-v3.json"], undefined);
  assert.equal(k.storage.get("refreshDue"), "1");
});
