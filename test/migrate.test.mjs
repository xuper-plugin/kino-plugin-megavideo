// Installs that already have a catalog (made by plugin 0.5.x, schema 1 or 2, or by an older Kino) move to the schema-3 index in
// place (src/catalog/sync.js): the old installs are built here with the storage keys and records 0.5.46 wrote.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createDecipheriv } from "node:crypto";
import { gunzipSync } from "node:zlib";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createKino } from "../sdk/kino-shim.mjs";
import { step, status, requestReinstall, ensureFresh } from "../src/catalog/sync.js";
import { resetHome } from "../src/data/home.js";
import { screen, screenEvent, search } from "../src/plugin.js";
import { titleRecords } from "../src/catalog/records.js";
import { buildLists } from "../src/catalog/lists.js";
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

/** What the server publishes: base 1 (seq 10) with titles 1..8 in 2 parts; a chunk 11..12 kills title 3 and adds a copy to 4. */
function published() {
  const rel = release();
  const p0 = rel.put("p0", partDoc(0, 2, ids(1, 4)), { titles: 4 });
  const p1 = rel.put("p1", partDoc(1, 2, ids(5, 8)), { titles: 4 });
  const c1 = rel.put("c1", {
    v: 1, type: "chunk", n: 1, from: 11, to: 12, pre: PRE, img: IMG, titles: [meta(3), meta(4)],
    servers: [["3", null, null, 0, "m3a.m3u8", "L8", 0], ["3", null, null, 0, "m3b.m3u8", "E4", 0], ["4", 1, 2, 0, "s4e2.m3u8", "L8", 1]],
  }, { from: 11, to: 12 });
  rel.setIndex({ schema: 1, head: 12, at: "2026-12-18T00:00:00Z", base: { id: 1, seq: 10, parts: [p0, p1] }, chunks: [c1], oldest: 9 });
  return rel;
}

let dir;
test.before(() => { dir = mkdtempSync(join(tmpdir(), "mv-migrate-")); });
test.after(() => { delete globalThis.kino; rmSync(dir, { recursive: true, force: true }); });

const SMALL = { key, batch: 2, batches: 1, backoffMs: 0 };
const kinoFor = (rel, { fetchImpl = rel.fetchImpl } = {}) => {
  const { kino } = createKino(manifest, { fetchImpl, storageFile: join(dir, `s-${Math.random()}.json`) });
  globalThis.kino = kino;
  return kino;
};
/** The same kino with `clear` counted: an in-place import never calls it. */
function spy(k) {
  const seen = { clears: 0 };
  globalThis.kino = { ...k, catalog: { ...k.catalog, clear: async (...a) => { seen.clears++; return k.catalog.clear(...a); } } };
  return seen;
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
const idsOf = async (k) => (await dump(k)).map((r) => r.id);
const LISTS = ["recentM", "recentS", "genres", "buckets", "facets", "gnames", "cats", "titles"];
const lists = (k) => Object.fromEntries(LISTS.map((n) => [n, k.storage.get(n)]));

/** The records of a title as 0.5.x stored them: t:, key pages and v:/e: blocks, none of them with `sv`. */
const oldRecords = (list) => list.flatMap((i) => titleRecords(partDoc(0, 1, [i]), title(i)));
const rowOf = (recs) => { const d = recs[0].data; return [recs[0].id.slice(2), d.k, d.g, d.ok, d.y, d.l]; };

/**
 * An install of 0.5.x: `list` titles in kino.catalog (plus a series, 98, with two key pages, and `extra` bare movies), the lists
 * made from them, and the keys of that plugin. `seq`/`schema` say which base it came from.
 */
async function installOld(k, { list = [1, 2, 3, 4, 5, 6, 99], schema = "2", seq = 8, extra = [] } = {}) {
  const recs = oldRecords(list);
  const rows = list.map((i) => rowOf(oldRecords([i])));
  const series = [
    { id: "t:98", title: "Serie vieja", sort: 98, data: { k: "s", g: [10], ok: 0, y: 1999, eb: 1, n: 2, e: "" } },
    { id: "t:98:k0", title: "", sort: 98, data: { e: "1.1" } }, { id: "t:98:k1", title: "", sort: 98, data: { e: "1.2" } },
    { id: "e:98:0", title: "", sort: 98, data: { s: [] } },
  ];
  recs.push(...series);
  rows.push(["98", "s", [10], 0, 1999, ""]);
  for (const i of extra) {
    recs.push({ id: `t:${i}`, title: `Vieja ${i}`, sort: i, data: { k: "m", g: [15], ok: 0, y: 2000, vb: 1, n: 0 } }, { id: `v:${i}:0`, title: "", sort: i, data: { s: [] } });
    rows.push([String(i), "m", [15], 0, 2000, ""]);
  }
  for (let a = 0; a < recs.length; a += 500) await k.catalog.upsert(recs.slice(a, a + 500));
  const v = buildLists(rows);
  for (const n of LISTS) k.storage.set(n, typeof v[n] === "number" ? String(v[n]) : JSON.stringify(v[n]));
  k.storage.set("seq", String(seq)); k.storage.set("baseId", "1"); k.storage.set("schema", schema); k.storage.set("listsV", "3");
  k.storage.set("index", JSON.stringify({ schema: Number(schema), native: schema === "2", base: { id: 1, seq, parts: [] }, chunks: [], oldest: 1 }));
  k.storage.set("indexAt", String(Date.now()));
  // the person's own things, which no migration touches
  k.storage.set("seen1", JSON.stringify([{ id: "2", kind: "s", at: 5 }, { id: "1", kind: "m", at: 4 }]));
  k.storage.set("noCopy", JSON.stringify([["5", Date.now()]]));
  k.storage.set("supporter", "1");
  k.storage.set("settingsX", "keep");
}
const mine = (k) => ({ seen1: k.storage.get("seen1"), noCopy: k.storage.get("noCopy"), supporter: k.storage.get("supporter"), settingsX: k.storage.get("settingsX") });
const LEFTOVERS = ["stash", "stash.0", "stash.1", "chunkSha", "chunkCursor", "chunkRemove", "dropped", "skipped", "indexAt", "importJob", "importFail"];

async function untilDone(opts = SMALL, check = async () => {}, max = 200) {
  for (let n = 1; n <= max; n++) { const r = await step(opts); await check(n); if (r.done) return n; }
  assert.fail("never done");
}

/** What a clean install of the same release ends with (JS path). */
async function fresh() {
  const k = kinoFor(published());
  await untilDone();
  return { all: await dump(k), lists: lists(k) };
}

test("a schema-2 install moves to the index in place: never cleared, searchable throughout, history and settings kept", async () => {
  const want = await fresh();
  const k = kinoFor(published());
  await installOld(k);
  const kept = mine(k);
  const seen = spy(k);
  const before = await k.catalog.count();
  assert.ok(before > 0);
  assert.equal(status().ready, true);
  let sawImport = false;
  await untilDone(SMALL, async () => {
    const s = status();
    assert.equal(s.ready && s.usable, true, "rows and search stay on at every step");
    if (s.importing) { sawImport = true; assert.equal(s.inPlace, true); }
    assert.ok((await k.catalog.count()) > 0, "never emptied");
    assert.ok((await k.catalog.search({ q: "Película 1" })).total > 0, "searchable");
    if (s.importing) { assert.equal(k.storage.get("seq"), "8", "the old place stays until the import ends"); assert.equal(k.storage.get("schema"), "2"); }
  });
  assert.ok(sawImport);
  assert.equal(seen.clears, 0);
  assert.equal(k.storage.get("schema"), "3");
  assert.equal(k.storage.get("seq"), "12");
  assert.equal(k.storage.get("listsV"), "3");
  assert.deepEqual(mine(k), kept);
  assert.deepEqual(lists(k), want.lists);
  // the title files and blocks of the old install are not part of the index: only the new t: records are checked here
  const t = (await dump(k)).filter((r) => /^t:\d+(:k\d+)?$/.test(r.id));
  assert.deepEqual(t, want.all);
  for (const n of LEFTOVERS) assert.equal(k.storage.get(n), null, n + " dropped");
});

test("titles gone from the new index leave search and the rows", async () => {
  const k = kinoFor(published());
  await installOld(k, { extra: ids(1001, 1300) });
  assert.ok((await k.catalog.search({ q: "Vieja 1200" })).total > 0);
  await untilDone();
  const all = await idsOf(k);
  for (const gone of ["t:99", "t:98", "t:98:k0", "t:98:k1", "t:1001", "t:1200", "t:1300"]) assert.ok(!all.includes(gone), gone);
  assert.equal((await k.catalog.search({ q: "Vieja 1200" })).total, 0);
  assert.equal((await k.catalog.search({ q: "Serie vieja" })).total, 0);
  const recent = JSON.parse(k.storage.get("recentM")).concat(JSON.parse(k.storage.get("recentS")));
  assert.ok(!recent.some((i) => i === "99" || i === "98" || Number(i) > 1000));
  assert.equal(k.storage.get("titles"), "7");
  // the blocks of a title that left may stay: nothing reads them without its t:
  assert.equal((await k.catalog.get(["e:98:0"])).length, 1);
  // the titles that stay are still there, with their old blocks until their file is read
  assert.ok(all.includes("t:1") && all.includes("t:8"));
});

test("a cut in the middle of the removal of gone titles goes on from where it was", async () => {
  const k = kinoFor(published());
  await installOld(k, { extra: ids(1001, 2300) }); // 1300 gone movies: three reads of 500
  let removes = 0;
  const real = k.catalog.remove;
  globalThis.kino = { ...k, catalog: { ...k.catalog, remove: async (...a) => { if (++removes === 2) throw Object.assign(new Error("cut"), { code: "cut" }); return real(...a); } } };
  let cut = false;
  for (let n = 0; n < 50 && !cut; n++) { try { await step(SMALL); } catch (e) { cut = e.code === "cut"; } }
  assert.ok(cut);
  assert.ok((await k.catalog.count()) > 0);
  assert.equal(status().ready && status().usable, true);
  globalThis.kino = k;
  await untilDone();
  const all = await idsOf(k);
  assert.ok(!all.some((i) => /^t:(99|98|1\d{3}|2[0-3]\d\d)$/.test(i)), "every gone title is out");
  assert.ok(all.includes("t:1") && all.includes("t:8"));
});

/** The keys an interrupted import of 0.5.x left: its base key had no `lists` hash, `seq` was erased when it started. */
function interrupted(k, kind) {
  k.storage.set("importBase", "1:aaaaaaaa.bbbbbbbb");
  k.storage.set("importPart", "1");
  k.storage.set("importCursor", "2");
  k.storage.set("importTotal", "8");
  k.storage.set("listsV", "3");
  k.storage.set("stash", JSON.stringify({ sha: "x", n: 2 })); k.storage.set("stash.0", "AAAA"); k.storage.set("stash.1", "BBBB");
  k.storage.set("chunkSha", "c"); k.storage.set("chunkCursor", "1"); k.storage.set("chunkRemove", "[]");
  k.storage.set("dropped", "1"); k.storage.set("skipped", "1"); k.storage.set("indexAt", "1");
  if (kind === "v2") {
    k.storage.set("schema", "2"); // not set by a start, but a v2 index was in hand
    k.storage.remove("schema");
    k.storage.set("importPart", "3");
    k.storage.set("importJob", JSON.stringify({ job: "old-job", sha: "x" }));
    k.storage.set("importFail", JSON.stringify({ sha: "x", n: 2, until: 0 }));
  }
}

test("an install cut in the middle of a v1 import, and one in the middle of a v2 import, both end on schema 3", async () => {
  const want = await fresh();
  for (const kind of ["v1", "v2"]) {
    const k = kinoFor(published());
    await installOld(k, { list: [1, 2, 99] });
    for (const n of ["seq", "baseId", "schema"]) k.storage.remove(n); // a start of 0.5.x erased them
    interrupted(k, kind);
    const kept = mine(k);
    // its half lists are not a usable catalog
    assert.equal(status().ready, false, kind);
    assert.equal(status().usable, false, kind + ": the half lists are not counted");
    const seen = spy(k);
    await untilDone();
    assert.equal(status().ready, true);
    assert.equal(k.storage.get("schema"), "3", kind);
    assert.equal(k.storage.get("seq"), "12");
    assert.equal(seen.clears, 1, kind + ": a first install starts from an empty catalog");
    assert.deepEqual((await dump(k)).filter((r) => /^t:\d+(:k\d+)?$/.test(r.id)), want.all);
    assert.deepEqual(lists(k), want.lists);
    assert.deepEqual(mine(k), kept);
    for (const n of LEFTOVERS) assert.equal(k.storage.get(n), null, kind + " " + n);
    assert.equal(k.storage.get("importJob"), null);
  }
});

test("a migration cut after the lists, and one cut between parts, finish on the next step", async () => {
  const want = await fresh();
  for (const stopAt of ["1", "2"]) { // importPart: the lists are in / the first part is in
    const rel = published();
    const k = kinoFor(rel);
    await installOld(k, { extra: ids(1001, 1010) });
    let sawStop = false;
    for (let n = 0; n < 100 && !sawStop; n++) { await step(SMALL); sawStop = k.storage.get("importPart") === stopAt; }
    assert.ok(sawStop, "reached part " + stopAt);
    assert.equal(k.storage.get("seq"), "8", "still the old place: a cut finds its way back to the same import");
    assert.equal(k.storage.get("schema"), "2");
    // a new runtime: nothing kept in memory, storage as it was
    const again = await import(`../src/catalog/sync.js?cut=${stopAt}${Math.random()}`);
    globalThis.kino = k;
    assert.equal(again.status().ready && again.status().usable, true);
    for (let n = 0; n < 100 && !(await again.step(SMALL)).done; n++);
    assert.equal(again.status().ready, true);
    assert.equal(k.storage.get("schema"), "3", "stop at " + stopAt);
    assert.equal(rel.fetches[rel.v3.lists.name] >= 1, true);
    assert.deepEqual((await dump(k)).filter((r) => /^t:\d+(:k\d+)?$/.test(r.id)), want.all);
    assert.deepEqual(lists(k), want.lists);
  }
});

test("another base published in the middle restarts the import, still in place", async () => {
  const rel = published();
  const k = kinoFor(rel);
  await installOld(k);
  const seen = spy(k);
  for (let n = 0; n < 100 && k.storage.get("importPart") !== "2"; n++) await step(SMALL);
  const first = k.storage.get("importBase");
  // the server publishes base 2: other file names, so another import key
  const p = rel.put("q0", { ...partDoc(0, 1, [1, 2, 11]), base: 2, seq: 20 }, { titles: 3 });
  rel.setIndex({ schema: 1, head: 20, at: "2026-12-19T00:00:00Z", base: { id: 2, seq: 20, parts: [p] }, chunks: [], oldest: 20 });
  assert.equal(await ensureFresh({ force: true }), true);
  await untilDone();
  assert.notEqual(first, null);
  assert.equal(seen.clears, 0);
  assert.equal(k.storage.get("baseId"), "2");
  assert.equal(k.storage.get("seq"), "20");
  assert.deepEqual((await idsOf(k)).filter((i) => /^t:\d+$/.test(i)), ["t:1", "t:11", "t:2"]);
});

test("a device too far behind takes the new base in place", async () => {
  const want = await fresh();
  const k = kinoFor(published());
  await installOld(k, { schema: "3", seq: 3 }); // the release's oldest change is 9: seq 3 cannot catch up on chunks
  const seen = spy(k);
  await untilDone(SMALL, async () => { assert.equal(status().ready && status().usable, true); assert.ok((await k.catalog.count()) > 0); });
  assert.equal(seen.clears, 0);
  assert.equal(k.storage.get("seq"), "12");
  assert.deepEqual((await dump(k)).filter((r) => /^t:\d+(:k\d+)?$/.test(r.id)), want.all);
});

test("a native Kino (importFile) moves a schema-2 install in place too", async () => {
  const rel = published();
  const { kino } = createKino(manifest, { fetchImpl: rel.fetchImpl, storageFile: join(dir, `n-${Math.random()}.json`) });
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
      jobs.set(`j${jobs.size}`, { state: "done", result: { summary: doc.summary } });
      return { job: `j${jobs.size - 1}` };
    },
    async importStatus(job) { return jobs.get(job); },
  };
  catalog.importFile.__mock = true;
  globalThis.kino = { ...kino, catalog };
  await installOld(kino);
  // the job the old plugin left running in Kino: it is forgotten, never polled
  kino.storage.set("importJob", JSON.stringify({ job: "gone", sha: "x" }));
  const seen = spy(globalThis.kino);
  await untilDone(SMALL, async () => assert.equal(status().ready && status().usable, true));
  assert.equal(seen.clears, 0);
  assert.equal(kino.storage.get("schema"), "3");
  assert.equal(kino.storage.get("importJob"), null);
});

test("a first import refused as busy (an old job still ending in Kino) waits and goes on", async () => {
  const rel = published();
  const { kino } = createKino(manifest, { fetchImpl: rel.fetchImpl, storageFile: join(dir, `b-${Math.random()}.json`) });
  let busy = 2;
  const real = { ...kino.catalog };
  const catalog = { ...real, async importFile() { if (busy-- > 0) throw Object.assign(new Error("busy"), { code: "busy" }); throw Object.assign(new Error("stop"), { code: "stop" }); }, async importStatus() { return null; } };
  catalog.importFile.__mock = true;
  globalThis.kino = { ...kino, catalog };
  await installOld(kino);
  const r = [];
  for (let n = 0; n < 6; n++) { try { r.push((await step(SMALL)).done); } catch (e) { r.push(e.code); } }
  assert.deepEqual(r.slice(0, 2), [false, false], "busy is no failure: no throw");
  assert.equal(r.includes("stop"), true, "and the step tries again");
  assert.equal(status().ready && status().usable, true);
});

test("Recargar todo clears and installs again; offline it loses nothing until the new base's first file is in", async () => {
  const k = kinoFor(published());
  await untilDone();
  const before = await dump(k);
  const online = globalThis.kino;
  // an extra title only the old catalog has
  await k.catalog.upsert([{ id: "t:555", title: "Sobrante", sort: 555, data: { k: "m", g: [15], ok: 0, y: 2000, vb: 1, n: 0 } }]);
  requestReinstall();
  assert.equal(k.storage.get("wipe"), "1");
  const seen = spy(k);
  const offline = { ...globalThis.kino, fetch: async () => { throw Object.assign(new Error("offline"), { code: "network" }); } };
  globalThis.kino = offline;
  await assert.rejects(step(SMALL));
  assert.equal(seen.clears, 0, "nothing cleared offline");
  assert.equal(status().usable, true);
  assert.ok((await k.catalog.get(["t:555"])).length === 1);
  globalThis.kino = { ...online, catalog: { ...online.catalog, clear: async (...a) => { seen.clears++; return k.catalog.clear(...a); } } };
  let wasEmpty = false;
  await untilDone(SMALL, async () => { if (status().importing && !status().ready) wasEmpty = true; });
  assert.ok(seen.clears >= 1, "cleared once the first file was in hand");
  assert.equal(wasEmpty, true, "the person waits at the gate while it installs again (as the dialog tells)");
  assert.equal(k.storage.get("wipe"), null);
  assert.deepEqual(await dump(k), before, "installed again, without the extra title");
  assert.equal(status().ready, true);
});

const main = { name: "main", params: {} };
const nodes = (t, out = []) => {
  if (Array.isArray(t)) { for (const x of t) nodes(x, out); return out; }
  if (!t || typeof t !== "object") return out;
  if (typeof t.type === "string") out.push(t);
  for (const v of Object.values(t)) if (v && typeof v === "object") nodes(v, out);
  return out;
};

test("the screen drives an import over a catalog behind the rows: no gate, no search wait, the Home read once at the end", async () => {
  resetHome();
  const rel = published();
  const { kino } = createKino(manifest, { fetchImpl: rel.fetchImpl, storageFile: join(dir, `ui-${Math.random()}.json`) });
  globalThis.kino = { ...kino, secret: () => key };
  await installOld(kino);
  const installed = { "xuper-plugin/kino-plugin-kino-resolver": true };
  const ev = (name, state) => ({ name, state, route: main, device: "phone" });
  const view = async (state) => nodes(await screen({ state, device: "phone", installed, route: main }));
  let state = (await screenEvent(ev("open", {}))).state;
  assert.equal(state.syncing, false, "no gate");
  assert.equal(state.catchUp, true);
  state = { ...state, ...(await screenEvent(ev("homeTick", state))).state }; // the Home is read once from the catalog on hand
  assert.equal(state.homeLoad, false);
  let reloads = 0, ticks = 0, sawImport = false;
  for (let n = 0; n < 100 && state.catchUp; n++) {
    const r = await screenEvent(ev("catchUp", state));
    state = { ...state, ...r.state };
    ticks++;
    if (r.state.homeLoad) { // the screen's own timer then reads it
      reloads++;
      assert.equal(status().importing, false, "asked only once the import is over");
      state = { ...state, ...(await screenEvent(ev("homeTick", state))).state };
    }
    if (state.importing) {
      sawImport = true;
      const all = await view(state);
      assert.ok(!all.some((x) => x.key === "gateBar"), "no full-screen progress");
      assert.ok(all.find((x) => x.key === "searchButton" || x.key === "nav-search").onPressed !== "searchWait", "search is not held");
      assert.equal(status().usable, true);
    }
  }
  assert.ok(sawImport && ticks > 3);
  // never on a tick of the import itself; after it, once when the import ends and once for the chunk that follows it (the usual read per change)
  assert.ok(reloads >= 1 && reloads <= 2, "reloads: " + reloads);
  assert.equal(state.importing, false);
  assert.equal(status().inPlace, false);
  assert.equal(k_get("seq"), "12");
  assert.ok((await search("Película 1")).length > 0);
});
const k_get = (n) => globalThis.kino.storage.get(n);
