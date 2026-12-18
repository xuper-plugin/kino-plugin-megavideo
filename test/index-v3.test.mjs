// The schema-3 index and nothing older (src/catalog/sync.js, release.js): what is read, in what order, what is stored, when the
// next read is due, and what is never asked for.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createDecipheriv } from "node:crypto";
import { gunzipSync } from "node:zlib";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createKino } from "../sdk/kino-shim.mjs";
import { step, status, ensureFresh, markRefreshDue } from "../src/catalog/sync.js";
import { KEY, key, release } from "./helpers.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(readFileSync(join(root, "kino-plugin.json"), "utf8"));

const PRE = [["https://cdn.a.test/", "cdn.a.test", null]];
const IMG = ["https://img.test/p/"];
const title = (i) => (i % 2
  ? { i: String(i), k: "m", t: `Película ${i}`, y: 2000 + i, g: [15], p: [0, `${i}.jpg`], s: [[0, `m${i}a.m3u8`, "L8"], [0, `m${i}b.m3u8`, "E4"]] }
  : { i: String(i), k: "s", t: `Serie ${i}`, y: 2000 + i, g: [10], p: [0, `${i}.jpg`], e: [[1, 1, [[0, `s${i}e1.m3u8`, "L8"]]]] });
const meta = (i) => { const { s, e, ...m } = title(i); return m; };
const ids = (a, b) => Array.from({ length: b - a + 1 }, (_, n) => a + n);
const partDoc = (part, parts, list) => ({ v: 1, type: "base", base: 1, part, parts, seq: 10, pre: PRE, img: IMG, titles: list.map(title) });

/** Base 1 (seq 10): titles 1..8 in 2 parts, and a chunk 11..12 that kills title 3 (both copies dead) and adds a copy to 4. */
function published(extra = {}) {
  const rel = release();
  const p0 = rel.put("p0", partDoc(0, 2, ids(1, 4)), { titles: 4 });
  const p1 = rel.put("p1", partDoc(1, 2, ids(5, 8)), { titles: 4 });
  const c1 = rel.put("c1", {
    v: 1, type: "chunk", n: 1, from: 11, to: 12, pre: PRE, img: IMG, titles: [meta(3), meta(4)],
    servers: [["3", null, null, 0, "m3a.m3u8", "L8", 0], ["3", null, null, 0, "m3b.m3u8", "E4", 0], ["4", 1, 2, 0, "s4e2.m3u8", "L8", 1]],
  }, { from: 11, to: 12 });
  rel.setIndex({ schema: 1, head: 12, at: "2026-12-18T00:00:00Z", base: { id: 1, seq: 10, parts: [p0, p1] }, chunks: [c1], oldest: 9, ...extra });
  return rel;
}

let dir;
test.before(() => { dir = mkdtempSync(join(tmpdir(), "mv-v3-")); });
test.after(() => { delete globalThis.kino; rmSync(dir, { recursive: true, force: true }); });

const kinoFor = (rel, { fetchImpl = rel.fetchImpl, storageFile = join(dir, `s-${Math.random()}.json`) } = {}) => {
  const { kino } = createKino(manifest, { fetchImpl, storageFile });
  globalThis.kino = kino;
  return globalThis.kino;
};
const SMALL = { key, batch: 2, batches: 1, backoffMs: 0 };
async function untilDone(opts = SMALL, max = 100) {
  for (let n = 1; n <= max; n++) if ((await step(opts)).done) return n;
  assert.fail("never done");
}
async function dump(k) {
  const out = [];
  for (let offset = 0; ; offset += 100) {
    const p = await k.catalog.search({ limit: 100, offset, order: "oldest" });
    out.push(...p.items);
    if (!p.items.length || out.length >= p.total) break;
  }
  return out.sort((a, b) => (a.id < b.id ? -1 : 1));
}
const lists = (k) => Object.fromEntries(["recentM", "recentS", "genres", "buckets", "facets", "gnames", "cats", "titles"].map((n) => [n, k.storage.get(n)]));
const H = 3600e3;

test("a new install: lists, then the parts, then the chunks; only t: records are stored", async () => {
  const rel = published();
  const k = kinoFor(rel);
  const v3 = rel.v3;
  const usable = [];
  for (let n = 0; n < 100; n++) { const r = await step(SMALL); usable.push([status().usable, k.storage.get("importPart")]); if (r.done) break; }
  assert.deepEqual(rel.hits.map(([, name]) => name).filter((x, i, a) => a.indexOf(x) === i), ["index-v3.json", v3.lists.name, v3.base.parts[0].name, v3.base.parts[1].name, v3.chunks[0].name]);
  assert.ok(rel.hits.every(([host]) => host === "router"), "the router first, and it had everything");
  // usable from the moment the lists and the first part are in, not before
  assert.ok(usable.some(([u, part]) => u && part === "2"));
  assert.ok(usable.every(([u, part]) => !u || Number(part) >= 2 || part === null));
  const all = await dump(k);
  assert.ok(all.length > 0 && all.every((r) => /^t:\d+(:k\d+)?$/.test(r.id)), "no link block: " + all.map((r) => r.id).join());
  assert.deepEqual(all.map((r) => r.id), ["t:1", "t:2", "t:4", "t:5", "t:6", "t:7", "t:8"], "title 3 left through the chunk");
  assert.equal(k.storage.get("seq"), "12");
  assert.equal(k.storage.get("schema"), "3");
  assert.equal(k.storage.get("listsV"), "3");
  assert.deepEqual(JSON.parse(k.storage.get("recentM")), ["7", "5", "1"]);
  assert.deepEqual(JSON.parse(k.storage.get("recentS")), ["8", "6", "4", "2"]);
  assert.equal(k.storage.get("titles"), "7");
  assert.equal(k.storage.get("nextRead") > Date.now(), true);
});

/** A native importFile that really does the job (download, decrypt, unzip, write): to compare with the plugin's own import. */
function nativeKino(rel, storageFile) {
  const { kino } = createKino(manifest, { fetchImpl: rel.fetchImpl, storageFile });
  const jobs = new Map();
  const catalog = {
    ...kino.catalog,
    async importFile(o) {
      const r = await kino.fetch(o.url, { timeoutMs: 10000 });
      const raw = Buffer.from(r.base64(), "base64");
      const d = createDecipheriv("aes-256-gcm", KEY, Buffer.from(o.decrypt.iv, "hex"));
      d.setAuthTag(raw.subarray(raw.length - 16));
      const doc = JSON.parse(gunzipSync(Buffer.concat([d.update(raw.subarray(0, raw.length - 16)), d.final()])).toString());
      await kino.catalog.remove(doc.remove);
      await kino.catalog.upsert(doc.upsert);
      const job = `j${jobs.size}`;
      jobs.set(job, { state: "done", result: { summary: doc.summary } });
      return { job };
    },
    async importStatus(job) { return jobs.get(job); },
  };
  catalog.importFile.__mock = true;
  globalThis.kino = { ...kino, catalog };
  return globalThis.kino;
}

test("the same result with and without importFile: equal records and equal lists", async () => {
  const a = kinoFor(published());
  await untilDone();
  const js = { all: await dump(a), lists: lists(a) };
  const b = nativeKino(published(), join(dir, `native-${Math.random()}.json`));
  assert.equal(typeof b.catalog.importFile, "function");
  await untilDone();
  assert.deepEqual(await dump(b), js.all);
  assert.deepEqual(lists(b), js.lists);
  assert.ok(js.all.length > 0);
});

test("a cut in the middle of a part goes on from its cursor", async () => {
  const ref = kinoFor(published());
  await untilDone();
  const want = { all: await dump(ref), lists: lists(ref) };
  const rel = published();
  const k = kinoFor(rel);
  await step({ ...SMALL, batch: 1 }); // the lists, and part 1 downloaded
  let calls = 0;
  globalThis.kino = { ...k, catalog: { ...k.catalog, upsert: async (...a) => { if (++calls > 2) throw Object.assign(new Error("cut"), { code: "cut" }); return k.catalog.upsert(...a); } } };
  await assert.rejects(step({ ...SMALL, batch: 1, batches: 10 }), { code: "cut" });
  const [sha, done] = k.storage.get("importCursor").split(":");
  assert.equal(sha, rel.v3.base.parts[0].sha256);
  assert.equal(done, "1", "saved after the first record; the second was written but not saved yet");
  assert.equal(k.storage.get("importPart"), "1");
  globalThis.kino = k;
  rel.reset();
  await untilDone();
  assert.equal(rel.fetches[rel.v3.base.parts[0].name], undefined, "the part is not downloaded again");
  assert.equal(rel.fetches[rel.v3.lists.name], undefined);
  assert.deepEqual(await dump(k), want.all);
  assert.deepEqual(lists(k), want.lists);
});

test("a part that fails from raw is read from the Release", async () => {
  const rel = published();
  const name = rel.v3.base.parts[1].name;
  const fetchImpl = async (url, o) => (String(url).includes(name) && /^https:\/\/(router\.xkplugins\.site|raw\.githubusercontent\.com)\//.test(String(url)) ? new Response("no", { status: 503 }) : rel.fetchImpl(url, o));
  const k = kinoFor(rel, { fetchImpl });
  await untilDone();
  assert.equal(status().ready, true);
  assert.deepEqual(rel.hits.filter(([, n]) => n === name), [["rel", name]], "the router and raw refused it without reaching the fake; the Release gave it");
  assert.equal(k.storage.get("importFail"), null, "a host that failed before the file came is no failure of the file");
  assert.equal(await k.catalog.count() > 0, true);
  // a bad copy on raw is no better than a missing one
  const rel2 = published();
  rel2.tamper.add(rel2.v3.base.parts[0].name);
  const k2 = kinoFor(rel2);
  const bad = new Set();
  for (let n = 0; n < 6 && !bad.size; n++) { try { await step(SMALL); } catch (e) { bad.add(e.code); } }
  assert.deepEqual([...bad], ["bad_hash"], "a copy that is wrong on every host is a failure");
  assert.equal(k2.storage.get("refreshDue"), "1");
});

test("a chunk row [i] removes the title from the catalog and the lists", async () => {
  const rel = published();
  const k = kinoFor(rel);
  await untilDone();
  assert.equal((await k.catalog.get(["t:3"])).length, 0);
  assert.ok(!JSON.parse(k.storage.get("recentM")).includes("3"));
  assert.ok(!Object.values(JSON.parse(k.storage.get("genres"))).some((l) => l.includes("3")));
  assert.ok(!JSON.stringify(JSON.parse(k.storage.get("buckets"))).includes('"3"'));
  assert.ok(!JSON.stringify(JSON.parse(k.storage.get("facets"))).includes('"3"'));
  assert.equal(k.storage.get("titles"), "7");
});

test("the next index read follows nextAt and the server's Date; 12 h without it", async () => {
  const at = Date.UTC(2026, 11, 18, 10);
  const read = async (nextAt, date) => {
    const rel = published(nextAt ? { nextAt: new Date(nextAt).toISOString() } : {});
    rel.date = date;
    const k = kinoFor(rel);
    const t0 = Date.now();
    assert.equal(await ensureFresh({ force: true }), true);
    return Number(k.storage.get("nextRead")) - t0;
  };
  const near = (ms, h) => assert.ok(ms >= h * H - 5000 && ms <= h * H + 30 * 60e3 + 5000, `${ms / H} h, wanted ${h} h plus up to 30 min`);
  near(await read(at + 5 * H, new Date(at).toUTCString()), 5);
  near(await read(at + 0.2 * H, new Date(at).toUTCString()), 1); // too soon: 1 h at least
  near(await read(at + 60 * H, new Date(at).toUTCString()), 24); // too far: 24 h at most
  near(await read(at - 3 * H, new Date(at).toUTCString()), 1); // nextAt already past
  near(await read(at + 5 * H, undefined), 12); // no Date header
  near(await read(at + 5 * H, "not a date"), 12); // an unparseable one is none
  near(await read(undefined, new Date(at).toUTCString()), 12); // no nextAt
});

test("a clock at 1970, or one that jumps back years, neither asks on every open nor stops asking", async () => {
  const rel = published();
  const k = kinoFor(rel);
  const real = Date.now;
  let now = 5000; // 1970
  Date.now = () => now;
  try {
    assert.equal(await ensureFresh(), true);
    assert.equal(rel.fetches["index-v3.json"], 1, "the first open reads it");
    now += 60e3;
    await ensureFresh(); await ensureFresh();
    assert.equal(rel.fetches["index-v3.json"], 1, "a minute later, not again");
    now += 13 * H;
    await ensureFresh();
    assert.equal(rel.fetches["index-v3.json"], 2, "the day goes by on that clock too");
    // the clock gets right: years ahead of what was stored
    now = Date.UTC(2026, 11, 18);
    await ensureFresh(); await ensureFresh();
    assert.equal(rel.fetches["index-v3.json"], 3, "once, then not on every open");
    // and a jump back of years: the stored time lies far ahead and is ignored
    now = Date.UTC(2021, 0, 1);
    await ensureFresh(); await ensureFresh();
    assert.equal(rel.fetches["index-v3.json"], 4, "once, then not on every open");
    now += 13 * H;
    await ensureFresh();
    assert.equal(rel.fetches["index-v3.json"], 5, "and it goes on asking when its time comes");
  } finally { Date.now = real; }
  assert.ok(k.storage.get("index"));
});

test("index-v3 unreadable: index.json and index-v2.json are never requested", async () => {
  const rel = published();
  const asked = [];
  const fetchImpl = async (url, o) => { asked.push(String(url)); return rel.fetchImpl(url, o); };
  const k = kinoFor(rel, { fetchImpl });
  rel.setIndexV3(null); // not published (404 on both hosts)
  assert.equal(await ensureFresh({ force: true }), false);
  await assert.rejects(step(SMALL), { code: "unavailable" });
  // another schema at index-v3.json is not an index for this plugin
  rel.setIndexV3({ schema: 2, cipher: "aes-256-gcm", base: { id: 1, seq: 10, parts: [] }, chunks: [] });
  assert.equal(await ensureFresh({ force: true }), false);
  // an install of an older plugin keeps its index of another schema: ignored, and nothing older is asked for
  k.storage.set("index", JSON.stringify({ schema: 2, native: true, base: { id: 1, seq: 10, parts: [] }, chunks: [] }));
  markRefreshDue();
  await assert.rejects(step(SMALL), { code: "unavailable" });
  assert.ok(asked.length >= 6);
  assert.ok(asked.every((u) => /\/index-v3\.json$/.test(u)), asked.join("\n"));
  assert.equal(asked.some((u) => /\/index(-v2)?\.json$/.test(u)), false);
});

test("an id in both remove and upsert of a file ends stored, with and without importFile (the app removes first)", async () => {
  const build = () => {
    const rel = published();
    const v = rel.v3;
    const rec = { id: "t:1", title: "Película 1 otra vez", sort: 1, data: { k: "m", g: [15], y: 2001, vb: 1 } };
    const part = rel.file("v3-base-9-part-00", { v: 1, upsert: [rec], remove: ["t:1", "t:555"] }, { titles: 1 });
    rel.setIndexV3({ ...v, base: { ...v.base, id: 9, parts: [part] }, chunks: [] });
    return rel;
  };
  for (const native of [false, true]) {
    const rel = build();
    const k = native ? nativeKino(rel, join(dir, `rm-${Math.random()}.json`)) : kinoFor(rel);
    await untilDone();
    const [t] = await k.catalog.get(["t:1"]);
    assert.equal(t && t.title, "Película 1 otra vez", native ? "importFile" : "the plugin's own import");
  }
});
