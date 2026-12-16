// The catalog through kino.catalog.importFile (README "How the plugin keeps it"): a schema-2 index, Kino importing the files,
// the plugin applying their `summary` to its lists. A Kino mock implements importFile/importStatus per the spec.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createKino } from "../sdk/kino-shim.mjs";
import { step, status, ensureFresh } from "../src/catalog/sync.js";
import { REL, release } from "./helpers.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(readFileSync(join(root, "kino-plugin.json"), "utf8"));
const OPTS = { backoffMs: 0 };

const sha = (n) => createHash("sha256").update(n).digest("hex");
const rec = (i) => ({ id: `t:${i}`, title: `Titulo ${i}`, sort: i, data: { k: i % 2 ? "m" : "s", vb: 1 } });
const sumOf = (ids) => ids.map((i) => [String(i), i % 2 ? "m" : "s", [i % 2 ? 15 : 10], 1, 2000 + i, "es"]);
const file = (name, doc, extra = {}) => ({ name, url: REL + name, sha256: sha(name), bytes: 10, iv: "00".repeat(12), doc, ...extra });

/** Base 1 (seq 10): 2 parts; one chunk 9..15 that re-writes title 3 and removes its old block. */
function indexV2() {
  const parts = [
    file("b0", { v: 1, upsert: [1, 2, 3].map(rec), remove: [], summary: sumOf([1, 2, 3]) }, { titles: 3 }),
    file("b1", { v: 1, upsert: [4, 5].map(rec), remove: [], summary: sumOf([4, 5]) }, { titles: 2 }),
  ];
  const chunk = file("c1", { v: 1, upsert: [{ ...rec(3), title: "Titulo 3 nuevo" }], remove: ["e:3:9"], summary: sumOf([3]) }, { from: 9, to: 15 });
  return { schema: 2, cipher: "aes-256-gcm", recordsFrom: "x", head: 15, base: { id: 1, seq: 10, parts }, chunks: [chunk], oldest: 9 };
}
const strip = (ix) => JSON.parse(JSON.stringify(ix, (k, v) => (k === "doc" ? undefined : v)));

let dir;
test.before(() => { dir = mkdtempSync(join(tmpdir(), "mv-native-")); });
test.after(() => { delete globalThis.kino; rmSync(dir, { recursive: true, force: true }); });

/**
 * A Kino with kino.catalog.importFile/importStatus. `script` can hold, per file name, a list of outcomes for its starts:
 * "ok", or an error code (start refused: "busy"; otherwise the job fails with it); `polls`: running answers before done.
 */
function setup({ index = indexV2(), native = true, polls = 1, script = {}, v2 = true, storage, phase = "download" } = {}) {
  const rel = release();
  const real = rel.fetchImpl;
  const pub = { ix2: strip(index), v2, reads: 0 };
  const fetchImpl = async (url) => {
    if (!String(url).endsWith("index-v2.json")) return real(url);
    pub.reads++;
    return pub.v2 ? new Response(JSON.stringify(pub.ix2), { status: 200 }) : new Response("missing", { status: 404 });
  };
  const { kino } = createKino(manifest, { fetchImpl, storageFile: storage || join(dir, `s-${Math.random()}.json`) });
  const byUrl = new Map([...index.base.parts, ...index.chunks].map((f) => [f.url, f]));
  /** The release now publishes another index (a chunk renamed, say); its files are served by Kino's mock. */
  const republish = (ix) => { pub.ix2 = strip(ix); for (const f of [...ix.base.parts, ...ix.chunks]) byUrl.set(f.url, f); };
  const jobs = new Map(), starts = [], polled = [];
  let n = 0;
  const catalog = {
    ...kino.catalog,
    async importFile(o) {
      const f = byUrl.get(o.url);
      starts.push(o);
      const out = (script[f.name] || []).shift() ?? "ok";
      if (out === "busy") throw Object.assign(new Error("busy"), { code: "busy" });
      assert.equal(o.sha256, f.sha256);
      const job = `j${++n}`;
      jobs.set(job, { f, left: polls, out });
      return { job };
    },
    async importStatus(job) {
      polled.push(job);
      const j = jobs.get(job);
      if (!j || j.out === "not_found") { jobs.delete(job); throw Object.assign(new Error("nf"), { code: "not_found" }); }
      if (j.left-- > 0) return { state: "running", phase, bytes: 1 };
      if (j.out === "queued") return { state: "queued" };
      if (j.out === "network404") return { state: "failed", error: { code: "network", message: "HTTP 404" } };
      if (j.out === "") return { state: "failed" };
      if (j.out !== "ok") return { state: "failed", error: { code: j.out, message: j.out } };
      await kino.catalog.remove(j.f.doc.remove);
      await kino.catalog.upsert(j.f.doc.upsert);
      return { state: "done", result: { upserted: j.f.doc.upsert.length, removed: 0, summary: j.f.doc.summary } };
    },
  };
  catalog.importFile.__mock = true;
  if (!native) delete catalog.importFile;
  globalThis.kino = { ...kino, catalog };
  return { rel, kino: globalThis.kino, starts, polled, jobs, pub, republish };
}

async function until(opts = OPTS, max = 60) {
  const labels = [];
  for (let i = 0; i < max; i++) {
    let r;
    try { r = await step(opts); } catch (e) { labels.push("ERR " + e.code); continue; }
    labels.push(r.label);
    if (r.done) return labels;
  }
  assert.fail("never done: " + labels.join(" | "));
}
const json = (k, name) => JSON.parse(k.storage.get(name));

test("importFile + index-v2: the base goes part by part through Kino, lists come from the summaries, then the chunk", async () => {
  const { kino, starts, rel } = setup();
  const labels = await until();
  assert.equal(labels[0], "Descargando parte 1 de 2");
  assert.ok(labels.includes("Descargando parte 2 de 2"));
  assert.equal(labels.at(-1), "Catálogo al día");
  assert.equal(rel.fetches["index.json"], undefined, "the v2 index was found: no v1 read");
  assert.deepEqual(starts.map((o) => o.url.slice(REL.length)), ["b0", "b1", "c1"]);
  assert.equal(starts[0].decrypt.alg, "aes-256-gcm");
  assert.equal(starts[0].gzip, true);
  assert.ok(starts[0].decrypt.key !== undefined && starts[0].decrypt.iv === "00".repeat(12));
  assert.deepEqual(json(kino, "recentM").sort(), ["1", "3", "5"]);
  assert.deepEqual(json(kino, "recentS").sort(), ["2", "4"]);
  assert.equal(kino.storage.get("seq"), "15");
  assert.equal(kino.storage.get("schema"), "2");
  assert.equal((await kino.catalog.get(["t:3"]))[0].title, "Titulo 3 nuevo");
  assert.equal(await kino.catalog.count(), 5);
  assert.deepEqual(status(), { ready: true, importing: false, cursor: 0, total: 0, titles: 5, noSpace: false, usable: true });
});

test("a chunk summary row [i] drops the title from the lists", async () => {
  const ix = indexV2();
  ix.chunks[0].doc.summary = [["4"]];
  const { kino } = setup({ index: ix });
  await until();
  assert.deepEqual(json(kino, "recentS"), ["2"]);
  assert.deepEqual(json(kino, "recentM").sort(), ["1", "3", "5"]);
});

test("a failed import retries with backoff and then goes on", async () => {
  const { starts, kino } = setup({ script: { b0: ["network"] } });
  await step({ backoffMs: 60000 }); // started, running
  await assert.rejects(step({ backoffMs: 60000 }), { code: "network" }); // failed
  const n = starts.length;
  const r = await step({ backoffMs: 60000 }); // inside the wait: nothing is started again
  assert.equal(starts.length, n);
  assert.equal(r.done, false);
  const f = JSON.parse(kino.storage.get("importFail"));
  kino.storage.set("importFail", JSON.stringify({ ...f, until: 0 })); // the wait is over
  const labels = await until(OPTS);
  assert.equal(labels.at(-1), "Catálogo al día");
  assert.equal(starts.filter((o) => o.url.endsWith("b0")).length, 2);
});

test("cancelled and busy are not failures: the file is started again", async () => {
  const { starts } = setup({ script: { b0: ["busy", "cancelled"] } });
  const labels = await until();
  assert.ok(!labels.some((l) => l.startsWith("ERR")), labels.join("|"));
  assert.equal(labels.at(-1), "Catálogo al día");
  assert.equal(starts.filter((o) => o.url.endsWith("b0")).length, 3);
});

test("a job Kino no longer knows (not_found) starts that file again", async () => {
  const { starts } = setup({ script: { b1: ["not_found"] } });
  const labels = await until();
  assert.equal(labels.at(-1), "Catálogo al día");
  assert.equal(starts.filter((o) => o.url.endsWith("b1")).length, 2);
});

test("without importFile, or without index-v2, the plugin's own path runs (index.json)", async () => {
  const a = setup({ native: false });
  await assert.rejects(step({ key: undefined }), { code: "unavailable" }); // the fake release has no v1 index here
  assert.equal(a.rel.fetches["index-v2.json"], undefined, "no importFile: index-v2 is not even asked for");
  assert.ok(a.rel.fetches["index.json"] >= 1);
  const b = setup({ v2: false });
  await assert.rejects(step({ key: undefined }), { code: "unavailable" });
  assert.equal(b.starts.length, 0);
  assert.ok(b.rel.fetches["index.json"] >= 1);
});

test("a schema-1 catalog moving to the new path starts one fresh base, once", async () => {
  const storage = join(dir, "switch.json");
  const old = setup({ native: false, v2: false, storage });
  const PRE = [["https://cdn.a.test/", "cdn.a.test", null]];
  const p0 = old.rel.put("base-1-part-00.json.gz.enc", {
    v: 1, type: "base", base: 1, part: 0, parts: 1, seq: 10, pre: PRE, img: ["https://img.test/p/"],
    titles: [{ i: "9", k: "m", t: "Vieja", y: 2001, g: [15], p: [0, "9.jpg"], s: [[0, "m9.m3u8", "L8"]] }],
  }, { titles: 1 });
  old.rel.setIndex({ schema: 1, cipher: "aes-256-gcm", head: 10, base: { id: 1, seq: 10, parts: [p0] }, chunks: [], oldest: 9 });
  const { key } = await import("./helpers.mjs");
  for (let i = 0; i < 20 && !(await step({ key })).done; i++);
  assert.equal(old.kino.storage.get("schema"), "1");
  assert.ok((await old.kino.catalog.count()) >= 1);
  const now = setup({ storage }); // same storage and catalog state is new (a fresh kit), the stored schema is 1
  now.kino.storage.set("index", JSON.stringify(strip(JSON.parse(old.kino.storage.get("index")))));
  await now.kino.catalog.upsert([{ id: "t:9", title: "Vieja", sort: 9, data: {} }]);
  await ensureFresh({ force: true }); // the index is read again: now it finds index-v2
  await until();
  assert.equal(now.kino.storage.get("schema"), "2");
  assert.equal(await now.kino.catalog.count(), 5, "old title gone: one fresh base");
  const first = now.starts.length;
  await until();
  assert.equal(now.starts.length, first, "no second fresh base");
});

test("a device on schema 2 whose index-v2 read fails keeps its index and catalog (no fall back to index.json)", async () => {
  const storage = join(dir, "keep2.json");
  const a = setup({ storage });
  await until();
  assert.equal(a.kino.storage.get("schema"), "2");
  const b = setup({ storage, v2: false }); // index-v2 now 404s
  b.kino.storage.set("index", a.kino.storage.get("index"));
  b.rel.setIndex({ schema: 1, cipher: "aes-256-gcm", head: 15, base: { id: 1, seq: 10, parts: [] }, chunks: [], oldest: 9 });
  await b.kino.catalog.upsert([{ id: "t:1", title: "x", sort: 1, data: {} }]);
  assert.equal(await ensureFresh({ force: true }), false);
  assert.equal(b.rel.fetches["index.json"], undefined, "index.json not asked for");
  assert.equal(JSON.parse(b.kino.storage.get("index")).native, true);
  assert.equal(b.kino.storage.get("schema"), "2");
  assert.equal(await b.kino.catalog.count(), 1, "not cleared");
});

test("a failed status without an error is import_failed and backs off", async () => {
  const { starts } = setup({ script: { b0: ["", ""] } });
  await step({ backoffMs: 60000 });
  await assert.rejects(step({ backoffMs: 60000 }), { code: "import_failed" });
  const n = starts.length;
  await step({ backoffMs: 60000 });
  assert.equal(starts.length, n, "backing off");
});

const failOnce = async (opts) => { for (let i = 0; i < 10; i++) { try { await step(opts); } catch { return; } } assert.fail("never failed"); };

test("a chunk gone from the release (HTTP 404) makes the index be read again and the renamed chunk is imported", async () => {
  const { kino, pub, republish } = setup({ script: { c1: ["network404"] } });
  await failOnce(OPTS); // the chunk: started, then failed with HTTP 404
  assert.ok(kino.storage.get("refreshDue") != null, "the index is owed a read");
  assert.ok(kino.storage.get("index") != null, "and kept");
  const ix = indexV2();
  ix.chunks = [file("c2", { v: 1, upsert: [{ ...rec(3), title: "Titulo 3 v2" }], remove: [], summary: sumOf([3]) }, { from: 9, to: 16 })];
  republish(ix);
  const reads = pub.reads;
  await until();
  assert.ok(pub.reads > reads, "index-v2 read again");
  assert.equal(kino.storage.get("seq"), "16");
  assert.equal((await kino.catalog.get(["t:3"]))[0].title, "Titulo 3 v2");
});

test("bad_hash marks the index to be read again (kept), and a failed index-v2 read does not fall back to index.json", async () => {
  const { kino, pub, rel } = setup({ script: { b0: ["bad_hash"] } });
  await failOnce(OPTS);
  assert.ok(kino.storage.get("refreshDue") != null);
  assert.equal(JSON.parse(kino.storage.get("index")).native, true, "kept");
  pub.v2 = false; // index-v2 cannot be read now, with the schema still unset
  const labels = await until();
  assert.equal(rel.fetches["index.json"], undefined, "never index.json on the native path");
  assert.equal(labels.at(-1), "Catálogo al día");
  assert.equal(kino.storage.get("schema"), "2");
});

test("a chunk's titles are un-hidden (noCopy) when it touches them", async () => {
  const ix = indexV2();
  ix.chunks[0].doc.summary = [["3", "m", [15], 1, 2003, "es"], ["4"]];
  const { kino } = setup({ index: ix });
  kino.storage.set("noCopy", JSON.stringify([["3", 1], ["5", 1], ["4", 1]]));
  await until();
  assert.deepEqual(JSON.parse(kino.storage.get("noCopy")), [["5", 1], ["4", 1]], "3 (touched, kept) is un-hidden; 4 left the catalog");
});

test("the next file starts in the step that finished the previous one", async () => {
  const { starts } = setup({ polls: 0 });
  const r = await step(OPTS);
  assert.equal(r.done, true, "everything in one step");
  assert.deepEqual(starts.map((o) => o.url.slice(REL.length)), ["b0", "b1", "c1"]);
});

test("waitMs: the step polls Kino's import itself (setup's loop has no timer)", async () => {
  const { polled } = setup({ polls: 3 });
  await step({ ...OPTS, waitMs: 1 });
  assert.ok(polled.length >= 4, "polled " + polled.length);
});

test("the label follows Kino's phase; an unknown state is never taken as done", async () => {
  const a = setup({ phase: "write" });
  assert.equal((await step(OPTS)).label, "Importando parte 1 de 2");
  const b = setup({ script: { b0: ["queued"] } });
  await step(OPTS); await step(OPTS);
  assert.equal(b.kino.storage.get("importPart"), "0");
  assert.equal(await b.kino.catalog.count(), 0);
});
