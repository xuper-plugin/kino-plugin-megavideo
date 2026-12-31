// The catalog through kino.catalog.importFile (README "How the plugin keeps it"): a schema-3 index, Kino importing the parts and the
// chunks, the plugin applying a chunk's `summary` to its lists. A Kino mock implements importFile/importStatus per the spec.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createKino } from "../sdk/kino-shim.mjs";
import { step, status } from "../src/catalog/sync.js";
import { buildLists } from "../src/catalog/lists.js";
import { home, screen, screenEvent } from "../src/plugin.js";
import { ROUTER, RAW, REL, release } from "./helpers.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(readFileSync(join(root, "kino-plugin.json"), "utf8"));
const OPTS = { backoffMs: 0 };

const rec = (i) => ({ id: `t:${i}`, title: `Titulo ${i}`, sort: i, data: { k: i % 2 ? "m" : "s", vb: 1 } });
const sumOf = (ids) => ids.map((i) => [String(i), i % 2 ? "m" : "s", [i % 2 ? 15 : 10], 1, 2000 + i, "es"]);

/** Base 1 (seq 10): the lists and 2 parts; one chunk 9..15 that re-writes title 3. Every file as { name, sha256, iv, doc }. */
function publish(rel, docs, { chunk = null, base = 1 } = {}) {
  const file = (prefix, doc, extra) => { const f = rel.file(prefix, doc, extra); docs.set(f.name, doc); return f; };
  const parts = [
    file("v3-b0", { v: 1, upsert: [1, 2, 3].map(rec), remove: [] }, { titles: 3 }),
    file("v3-b1", { v: 1, upsert: [4, 5].map(rec), remove: [] }, { titles: 2 }),
  ];
  const lists = file("v3-lists", { v: 1, seq: 10, values: buildLists(sumOf([1, 2, 3, 4, 5])) });
  const c = chunk || { upsert: [{ ...rec(3), title: "Titulo 3 nuevo" }], remove: [], summary: sumOf([3]), to: 15 };
  const chunks = [file("v3-c1", { v: 1, upsert: c.upsert, remove: c.remove, summary: c.summary }, { from: 9, to: c.to })];
  const ix = { schema: 3, cipher: "aes-256-gcm", head: c.to, base: { id: base, seq: 10, parts }, lists, chunks, oldest: 9 };
  rel.setIndexV3(ix);
  return ix;
}

let dir;
test.before(() => { dir = mkdtempSync(join(tmpdir(), "mv-native-")); });
test.after(() => { delete globalThis.kino; rmSync(dir, { recursive: true, force: true }); });

/**
 * A Kino with kino.catalog.importFile/importStatus (the parts and chunks come through it; the lists are read over HTTP).
 * `script` can hold, per file name, a list of outcomes for its starts: "ok", or an error code (start refused: "busy"; otherwise the
 * job fails with it); `polls`: running answers before done.
 */
function setup({ chunk, native = true, polls = 1, script = {}, storage, phase = "download", routerDown = false, allDown = false } = {}) {
  const rel = release();
  const docs = new Map();
  publish(rel, docs, { chunk });
  const { kino } = createKino(manifest, { fetchImpl: rel.fetchImpl, storageFile: storage || join(dir, `s-${Math.random()}.json`) });
  const jobs = new Map(), starts = [], polled = [];
  const nameOf = (url) => url.replace(ROUTER, "").replace(RAW, "").replace(REL, "");
  let n = 0;
  const catalog = {
    ...kino.catalog,
    async importFile(o) {
      const name = nameOf(o.url);
      starts.push(o);
      const out = allDown || (routerDown && o.url.startsWith(ROUTER)) ? "network" : (script[name.replace(/-[0-9a-f]{12}\.enc$/, "")] || []).shift() ?? "ok";
      if (out === "busy") throw Object.assign(new Error("busy"), { code: "busy" });
      const job = `j${++n}`;
      jobs.set(job, { doc: docs.get(name), left: polls, out });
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
      await kino.catalog.remove(j.doc.remove);
      await kino.catalog.upsert(j.doc.upsert);
      return { state: "done", result: { upserted: j.doc.upsert.length, removed: 0, summary: j.doc.summary } };
    },
  };
  catalog.importFile.__mock = true;
  if (!native) delete catalog.importFile;
  globalThis.kino = { ...kino, catalog };
  /** The release now publishes another index (a chunk renamed, say); its files are served by Kino's mock. */
  const republish = (opts) => publish(rel, docs, opts);
  return { rel, kino: globalThis.kino, starts, polled, jobs, republish };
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
const names = (starts) => starts.map((o) => o.url.replace(ROUTER, "").replace(RAW, "").replace(REL, "").replace(/-[0-9a-f]{12}\.enc$/, ""));

test("importFile + index-v3: the lists come over HTTP, the parts go through Kino, then the chunk's summary changes the lists", async () => {
  const { kino, starts, rel } = setup();
  const labels = await until();
  assert.equal(labels[0], "Descargando parte 1 de 2");
  assert.ok(labels.includes("Preparando el catálogo"), "part 1 is in, the lists are next");
  assert.equal(labels.at(-1), "Catálogo al día");
  assert.equal(rel.fetches["index.json"], undefined);
  assert.equal(rel.fetches[rel.v3.lists.name], 1, "the lists are read by the plugin");
  assert.deepEqual(names(starts), ["v3-b0", "v3-b1", "v3-c1"]);
  assert.ok(starts.every((o) => o.url.startsWith(ROUTER)), "the router first");
  assert.equal(starts[0].decrypt.alg, "aes-256-gcm");
  assert.equal(starts[0].gzip, true);
  assert.ok(starts[0].decrypt.key !== undefined && starts[0].decrypt.iv === rel.v3.base.parts[0].iv);
  assert.deepEqual(json(kino, "recentM").sort(), ["1", "3", "5"]);
  assert.deepEqual(json(kino, "recentS").sort(), ["2", "4"]);
  assert.equal(kino.storage.get("seq"), "15");
  assert.equal(kino.storage.get("schema"), "3");
  assert.equal((await kino.catalog.get(["t:3"]))[0].title, "Titulo 3 nuevo");
  assert.equal(await kino.catalog.count(), 5);
  assert.deepEqual(status(), { ready: true, importing: false, cursor: 0, total: 0, titles: 5, noSpace: false, usable: true, inPlace: false });
});

test("a chunk summary row [i] drops the title from the lists", async () => {
  const { kino } = setup({ chunk: { upsert: [], remove: ["t:4"], summary: [["4"]], to: 15 } });
  await until();
  assert.deepEqual(json(kino, "recentS"), ["2"]);
  assert.deepEqual(json(kino, "recentM").sort(), ["1", "3", "5"]);
  assert.equal((await kino.catalog.get(["t:4"])).length, 0);
});

const failOnce = async (opts) => { for (let i = 0; i < 10; i++) { try { await step(opts); } catch { return; } } assert.fail("never failed"); };
const retry = (kino) => { const f = JSON.parse(kino.storage.get("importFail")); kino.storage.set("importFail", JSON.stringify({ ...f, until: 0 })); };

test("a failed import goes to the next host at once, and the backoff starts when every host has failed", async () => {
  const { starts, kino } = setup({ script: { "v3-b0": ["network", "network", "network"] } });
  const waitOf = () => JSON.parse(kino.storage.get("importFail")).until - Date.now();
  await failOnce({ backoffMs: 60000 });
  assert.ok(waitOf() <= 0, "the router failed: the next host has no wait");
  await failOnce({ backoffMs: 60000 });
  assert.ok(waitOf() <= 0, "raw failed: the Release has no wait");
  await failOnce({ backoffMs: 60000 });
  assert.ok(waitOf() > 50000, "every host failed: now it waits");
  const n = starts.length;
  const r = await step({ backoffMs: 60000 }); // inside the wait: nothing is started again
  assert.equal(starts.length, n);
  assert.equal(r.done, false);
  assert.equal(JSON.parse(kino.storage.get("importFail")).n, 3);
  retry(kino); // the wait is over
  const labels = await until(OPTS);
  assert.equal(labels.at(-1), "Catálogo al día");
  const b0 = starts.filter((o) => o.url.includes("v3-b0")).map((o) => o.url.slice(0, o.url.indexOf("v3-b0")));
  assert.deepEqual(b0, [ROUTER, RAW, REL, ROUTER], "the next host after each failure, the router again once all failed");
});

test("with the first host down a whole base goes in with no backoff wait", async () => {
  const { starts, kino } = setup({ routerDown: true });
  const labels = await until({ backoffMs: 60000 }); // any wait would leave a file stuck for 60 s
  assert.equal(labels.at(-1), "Catálogo al día");
  assert.equal(kino.storage.get("seq"), "15");
  assert.equal(starts.filter((o) => o.url.startsWith(ROUTER)).length, starts.filter((o) => o.url.startsWith(RAW)).length, "every file tried the router once, then raw");
});

test("with every host down the waits are 5 s, 10 s, 20 s", async () => {
  const { kino } = setup({ allDown: true });
  const waits = [];
  for (let i = 0; i < 5; i++) {
    await failOnce({ backoffMs: 5000 });
    const f = JSON.parse(kino.storage.get("importFail"));
    if (f.n >= 3) waits.push(Math.round((f.until - Date.now()) / 1000));
    retry(kino);
  }
  assert.deepEqual(waits.map((w) => Math.round(w / 5) * 5), [5, 10, 20]);
});

test("cancelled and busy are not failures: the file is started again", async () => {
  const { starts } = setup({ script: { "v3-b0": ["busy", "cancelled"] } });
  const labels = await until();
  assert.ok(!labels.some((l) => l.startsWith("ERR")), labels.join("|"));
  assert.equal(labels.at(-1), "Catálogo al día");
  const b0 = starts.filter((o) => o.url.includes("v3-b0"));
  assert.equal(b0.length, 3);
  assert.ok(b0.every((o) => o.url.startsWith(ROUTER)), "neither counts as a failure: the same host");
});

test("a job Kino no longer knows (not_found) starts that file again", async () => {
  const { starts } = setup({ script: { "v3-b1": ["not_found"] } });
  const labels = await until();
  assert.equal(labels.at(-1), "Catálogo al día");
  assert.equal(starts.filter((o) => o.url.includes("v3-b1")).length, 2);
});

test("without importFile the plugin imports the same files itself", async () => {
  const { kino, starts } = setup({ native: false });
  const labels = await until();
  assert.equal(labels.at(-1), "Catálogo al día");
  assert.equal(starts.length, 0);
  assert.equal(kino.storage.get("seq"), "15");
  assert.equal(await kino.catalog.count(), 5);
});

test("a failed status without an error is import_failed and backs off", async () => {
  const { starts } = setup({ script: { "v3-b0": ["", "", ""] } });
  await failOnce({ backoffMs: 60000 });
  await failOnce({ backoffMs: 60000 });
  await assert.rejects(async () => { for (let i = 0; i < 5; i++) await step({ backoffMs: 60000 }); }, { code: "import_failed" });
  const n = starts.length;
  await step({ backoffMs: 60000 });
  assert.equal(starts.length, n, "backing off");
});


test("a chunk gone from the release (HTTP 404) marks the index owed only after every host failed it, and the renamed chunk is imported", async () => {
  const { kino, rel, republish } = setup({ script: { "v3-c1": ["network404", "network404", "network404"] } });
  await failOnce(OPTS); // the chunk: started from the router, then failed with HTTP 404
  assert.equal(kino.storage.get("refreshDue"), null, "one host is not enough");
  retry(kino);
  await failOnce(OPTS); // from raw
  assert.equal(kino.storage.get("refreshDue"), null, "nor two");
  retry(kino);
  await failOnce(OPTS); // from the Release: gone there too
  assert.ok(kino.storage.get("refreshDue") != null, "the index is owed a read");
  assert.ok(kino.storage.get("index") != null, "and kept");
  republish({ chunk: { upsert: [{ ...rec(3), title: "Titulo 3 v2" }], remove: [], summary: sumOf([3]), to: 16 } });
  rel.reset();
  retry(kino);
  await until();
  assert.ok(rel.fetches["index-v3.json"] >= 1, "the index is read again");
  assert.equal(kino.storage.get("seq"), "16");
  assert.equal((await kino.catalog.get(["t:3"]))[0].title, "Titulo 3 v2");
});

test("bad_hash on every host marks the index to be read again (kept); the next read gives the good file", async () => {
  const { kino, rel, republish } = setup({ script: { "v3-b0": ["bad_hash", "bad_hash", "bad_hash"] } });
  await failOnce(OPTS);
  assert.equal(kino.storage.get("refreshDue"), null);
  retry(kino);
  await failOnce(OPTS);
  retry(kino);
  await failOnce(OPTS);
  assert.ok(kino.storage.get("refreshDue") != null);
  assert.equal(JSON.parse(kino.storage.get("index")).schema, 3, "kept");
  republish();
  rel.reset();
  retry(kino);
  const labels = await until();
  assert.equal(rel.fetches["index.json"], undefined);
  assert.equal(rel.fetches["index-v2.json"], undefined);
  assert.equal(labels.at(-1), "Catálogo al día");
  assert.equal(kino.storage.get("schema"), "3");
});

test("a chunk's titles are un-hidden (noCopy) when it touches them", async () => {
  const { kino } = setup({ chunk: { upsert: [rec(3)], remove: ["t:4"], summary: [["3", "m", [15], 1, 2003, "es"], ["4"]], to: 15 } });
  kino.storage.set("noCopy", JSON.stringify([["3", 1], ["5", 1], ["4", 1]]));
  await until();
  assert.deepEqual(JSON.parse(kino.storage.get("noCopy")), [["5", 1], ["4", 1]], "3 (touched, kept) is un-hidden; 4 left the catalog");
});

test("the next file starts in the step that finished the previous one", async () => {
  const { starts } = setup({ polls: 0 });
  const first = await step(OPTS);
  assert.deepEqual([first.done, first.progress], [false, 0.6], "part 1 ends its step, so the screen shows it");
  assert.equal((await step(OPTS)).done, true, "everything else in one step");
  assert.deepEqual(names(starts), ["v3-b0", "v3-b1", "v3-c1"]);
});

test("waitMs: the step polls Kino's import itself (setup's loop has no timer)", async () => {
  const { polled } = setup({ polls: 3 });
  await step({ ...OPTS, waitMs: 1 });
  assert.ok(polled.length >= 4, "polled " + polled.length);
});

test("the label follows Kino's phase; an unknown state is never taken as done", async () => {
  setup({ phase: "write" });
  assert.equal((await step(OPTS)).label, "Importando parte 1 de 2");
  const b = setup({ script: { "v3-b0": ["queued"] } });
  await step(OPTS); await step(OPTS);
  assert.deepEqual([b.kino.storage.get("importPart"), b.kino.storage.get("importEarly"), status().cursor], ["0", null, 0], "part 1 is not in");
  assert.equal(await b.kino.catalog.count(), 0);
});

test("pollMs: a screen step waits a moment for Kino's import and starts the next file itself, without a tick per file", async () => {
  const { starts } = setup({ polls: 2 });
  await step({ ...OPTS, pollMs: 5 }); // the lists, then every part as soon as the one before it is in
  assert.ok(names(starts).length >= 2, "more than one file in one step: " + names(starts));
  // an import that takes long does not hold the step: the person's taps wait behind it
  setup({ polls: 1e6 });
  const t = Date.now();
  await step({ ...OPTS, pollMs: 5 });
  assert.ok(Date.now() - t < 2500, "it lets go after about 1.5 s");
});

test("pollMs never sleeps through a backoff (only setup's loop does)", async () => {
  const { kino } = setup({ script: { "v3-b0": ["network", "network", "network"] } });
  for (let i = 0; i < 12 && !(JSON.parse(kino.storage.get("importFail") || "{}").n >= 3); i++) { try { await step({ backoffMs: 60000, pollMs: 5 }); } catch { /* the failures */ } }
  const t = Date.now();
  await step({ backoffMs: 60000, pollMs: 5 });
  assert.ok(Date.now() - t < 1000);
});

test("a first install: part 1 is asked before the lists, its percentage shows before they are opened, and part 2 comes in meanwhile", async () => {
  const { kino, starts, rel } = setup();
  const listsRead = () => rel.fetches[rel.v3.lists.name] || 0;
  await step(OPTS);
  assert.deepEqual(names(starts), ["v3-b0"], "the first thing asked is a part");
  assert.equal(listsRead(), 0);
  for (let i = 0; i < 5 && !status().cursor; i++) await step(OPTS);
  assert.deepEqual([status().cursor, status().total, status().usable, listsRead()], [3, 5, false, 0], "part 1 counts at once; the rows wait for the lists");
  assert.deepEqual(names(starts), ["v3-b0", "v3-b1"], "part 2 is on its way before the lists are opened");
  await until();
  assert.deepEqual(names(starts), ["v3-b0", "v3-b1", "v3-c1"], "each file is imported once");
  assert.equal(await kino.catalog.count(), 5);
  assert.equal(kino.storage.get("importEarly"), null);
});

test("a base that is cut again after part 1 starts over: the part that came in for the old one does not count", async () => {
  const { kino, starts, republish } = setup();
  for (let i = 0; i < 5 && !status().cursor; i++) await step(OPTS);
  assert.equal(status().cursor, 3);
  const ix = republish({ base: 2 });
  kino.storage.set("index", JSON.stringify(ix));
  await until();
  assert.equal(names(starts).filter((x) => x === "v3-b0").length, 2);
  assert.equal(await kino.catalog.count(), 5);
  assert.equal(kino.storage.get("seq"), "15");
});

// ---- ahead of the person ----

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const cursorAt = async (n) => { for (let i = 0; i < 200 && status().cursor < n; i++) await wait(20); return status().cursor; };

test("Kino's own call at the install answers at once; behind it a part comes in, the next one starts and the lists wait for the person", async () => {
  const { kino, starts, rel } = setup();
  kino.appVersion = "1.3.0";
  await home();
  assert.equal(status().cursor, 0, "the answer does not wait for the import");
  assert.equal(await cursorAt(3), 3);
  await wait(200);
  assert.deepEqual([names(starts), status().cursor], [["v3-b0", "v3-b1"], 3], "one short step: whoever opens the plugin waits behind it");
  await home(); // Kino starts again and the person has not opened it: the next part
  assert.equal(await cursorAt(5), 5);
  await home();
  await wait(100);
  assert.deepEqual(names(starts), ["v3-b0", "v3-b1"], "nothing left to do ahead");
  assert.equal(rel.fetches[rel.v3.lists.name] || 0, 0, "opening the lists is heavy work for a slow TV");
  assert.deepEqual([status().ready, status().usable], [false, false]);
  await until();
  assert.deepEqual(names(starts), ["v3-b0", "v3-b1", "v3-c1"], "each file is imported once");
  assert.deepEqual([await kino.catalog.count(), status().ready, kino.storage.get("importEarly")], [5, true, null]);
});

test("a cut in the middle goes on from the last part in", async () => {
  const { starts, kino } = setup();
  await step({ ...OPTS, partsOnly: true, waitMs: 5 });
  assert.equal(status().cursor, 3);
  await until();
  assert.deepEqual(names(starts), ["v3-b0", "v3-b1", "v3-c1"]);
  assert.equal(await kino.catalog.count(), 5);
});

test("a Kino that would hold the answer until the import ends (before 1.1.2), or that imports nothing itself, is left alone", async () => {
  for (const [appVersion, native] of [["1.1.1", true], ["1.3.0", false]]) {
    const { kino, starts } = setup({ native });
    kino.appVersion = appVersion;
    await home();
    await wait(200);
    assert.deepEqual([starts.length, status().importing], [0, false]);
  }
});

test("the parts go on coming in while the person reads the welcome; the timer ends with them, or with a failure", async () => {
  globalThis.__realSupporter = true;
  try {
    const { rel } = setup();
    assert.equal((await screen({ state: {} })).every.event, "ahead");
    let r = null;
    for (let i = 0; i < 20 && !r; i++) r = await screenEvent({ name: "ahead", state: {} });
    assert.deepEqual(r, { state: { aheadDone: 1 } });
    assert.deepEqual([status().cursor, rel.fetches[rel.v3.lists.name] || 0], [5, 0]);
    assert.equal((await screen({ state: {} })).every, undefined);
    setup();
    globalThis.kino = { ...globalThis.kino, fetch: async () => { throw Object.assign(new Error("offline"), { code: "network" }); } };
    assert.deepEqual(await screenEvent({ name: "ahead", state: {} }), { state: { aheadDone: 1 } });
    assert.equal((await screen({ state: { aheadDone: 1 } })).every, undefined);
  } finally { delete globalThis.__realSupporter; }
});
