// One title's file (src/catalog/titlefile.js): downloaded when the title is opened, checked, stored.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createKino } from "../sdk/kino-shim.mjs";
import { ensureTitle, titlePath } from "../src/catalog/titlefile.js";
import { ROUTER, REL } from "../src/catalog/release.js";
import { key, sealTitle } from "./helpers.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(readFileSync(join(root, "kino-plugin.json"), "utf8"));
const OPT = { key };

const server = (n) => [`https://cdn.a.test/x${n}.m3u8`, "L", 8, null, null, "cdn.a.test"];
const rec = (id, data, title = "") => ({ id, title, sort: 0, data });
/** A title file for series/movie `id`: `blocks` blocks, version `sv`. */
function file(id, { sv = 1, blocks = 1, kind = "s", i = id } = {}) {
  const p = kind === "s" ? "e" : "v", f = kind === "s" ? "eb" : "vb";
  return {
    v: 1, i, sv,
    upsert: [
      rec(`t:${id}`, { k: kind, t: `Title ${id}`, [f]: blocks, sv }, `Title ${id}`),
      ...Array.from({ length: blocks }, (_, n) => rec(`${p}:${id}:${n}`, { "1.1": [server(n)], ...(n === 0 ? { sv } : {}) })),
    ],
  };
}

/** A kino whose raw host serves `files` (id -> sealed bytes); `hits` counts requests. */
function setup(files = {}, { hang = null } = {}) {
  const hits = [];
  const fetchImpl = async (url, init) => {
    hits.push(String(url));
    if (hang && String(url).startsWith(hang)) await new Promise((_, no) => init && init.signal && init.signal.addEventListener("abort", () => no(new Error("timeout"))));
    await new Promise((r) => setImmediate(r));
    const m = /\/t\/\d\d\/(\d+)\.enc$/.exec(String(url));
    const body = m ? files[m[1]] : null;
    return body ? new Response(body, { status: 200 }) : new Response("no", { status: 404 });
  };
  const { kino } = createKino(manifest, { fetchImpl, storageFile: join(tmpdir(), `tf-${Math.random().toString(36).slice(2)}.json`) });
  globalThis.kino = kino;
  return { kino: globalThis.kino, hits };
}
const ids = async (k, list) => (await k.catalog.get(list)).map((r) => r.id).sort();

test("titlePath: two digits of the id, null unless 1 to 15 digits", () => {
  assert.equal(titlePath("107"), "t/07/107.enc");
  assert.equal(titlePath("5"), "t/05/5.enc");
  for (const bad of ["", "abc", "1/2", "../1", "1234567890123456", "1e3", 107, null]) assert.equal(titlePath(bad), null, String(bad));
});

test("first open: downloads the file, stores its blocks, then is fresh with no request", async () => {
  const { kino: k, hits } = setup({ 11: sealTitle(file("11", { sv: 4, blocks: 2 })) });
  await k.catalog.upsert([rec("t:11", { k: "s", t: "Title 11", eb: 2, sv: 4 }, "Title 11")]);
  assert.equal(await ensureTitle("11", OPT), "updated");
  assert.deepEqual(await ids(k, ["e:11:0", "e:11:1"]), ["e:11:0", "e:11:1"]);
  assert.equal(await ensureTitle("11", OPT), "fresh");
  assert.equal(hits.length, 1);
  assert.equal(hits[0], ROUTER + "t/11/11.enc");
});

test("a title not in the index yet gets its t: from the file", async () => {
  const { kino: k } = setup({ 12: sealTitle(file("12", { sv: 2, kind: "m", blocks: 2 })) });
  assert.equal(await ensureTitle("12", OPT), "updated");
  const [t] = await k.catalog.get(["t:12"]);
  assert.equal(t.title, "Title 12");
  assert.equal(t.data.vb, 2);
  assert.deepEqual(await ids(k, ["v:12:0", "v:12:1"]), ["v:12:0", "v:12:1"]);
});

test("a newer sv in the index downloads again and removes surplus blocks", async () => {
  const { kino: k } = setup({ 7: sealTitle(file("7", { sv: 2, blocks: 1 })) });
  await k.catalog.upsert([
    rec("t:7", { k: "s", t: "Title 7", eb: 3, sv: 2 }, "Title 7"),
    rec("e:7:0", { "1.1": [server(9)], sv: 1 }), rec("e:7:1", { "1.2": [server(8)] }), rec("e:7:2", { "1.3": [server(7)] }),
    rec("e:7:3", { "1.4": [server(6)] }), // beyond the stored count: an older install's leftover, found by the probe
  ]);
  assert.equal(await ensureTitle("7", OPT), "updated");
  assert.deepEqual(await ids(k, ["e:7:0", "e:7:1", "e:7:2", "e:7:3"]), ["e:7:0"]);
  const [b0] = await k.catalog.get(["e:7:0"]);
  assert.equal(b0.data.sv, 2);
  assert.deepEqual(b0.data["1.1"], [server(0)]);
  // the t: stays (same sv) but its count matches the blocks stored
  assert.equal((await k.catalog.get(["t:7"]))[0].data.eb, 1);
});

test("a local t: that is newer keeps its data, and its count covers the file's blocks", async () => {
  const { kino: k } = setup({ 8: sealTitle(file("8", { sv: 1, blocks: 3 })) });
  await k.catalog.upsert([rec("t:8", { k: "s", t: "Newer", eb: 1, sv: 5 }, "Newer")]);
  assert.equal(await ensureTitle("8", OPT), "updated");
  const [t] = await k.catalog.get(["t:8"]);
  assert.equal(t.data.t, "Newer");
  assert.equal(t.data.sv, 5);
  assert.equal(t.data.eb, 3);
});

test("an old raw copy is used and stays not fresh; no second request for 10 minutes", async () => {
  const files = { 9: sealTitle(file("9", { sv: 3 })) };
  const { kino: k, hits } = setup(files);
  await k.catalog.upsert([rec("t:9", { k: "s", t: "Title 9", eb: 1, sv: 5 }, "Title 9")]);
  assert.equal(await ensureTitle("9", OPT), "updated");
  assert.equal((await k.catalog.get(["e:9:0"]))[0].data.sv, 3); // its own sv, below the index's
  assert.equal(await ensureTitle("9", OPT), "kept");
  assert.equal(await ensureTitle("9", { ...OPT, force: true }), "kept");
  assert.equal(hits.length, 1);
  const real = Date.now;
  Date.now = () => real() + 11 * 60000;
  files[9] = sealTitle(file("9", { sv: 5 })); // raw caught up
  try { assert.equal(await ensureTitle("9", OPT), "updated"); } finally { Date.now = real; }
  assert.equal(hits.length, 2);
});

test("offline with blocks of an older install: kept; offline with none: missing", async () => {
  const { kino: k } = setup({});
  await k.catalog.upsert([rec("t:21", { k: "m", t: "Old", vb: 1 }, "Old"), rec("v:21:0", { s: [server(1)] })]); // no sv: never fresh
  assert.equal(await ensureTitle("21", OPT), "kept");
  assert.equal(await ensureTitle("22", OPT), "missing");
  assert.equal(await k.catalog.count(), 2);
});

test("a tampered file, another title's file and a non-numeric id never reach kino.catalog", async () => {
  const tampered = Buffer.from(sealTitle(file("31")));
  tampered[20] ^= 1;
  const other = file("33", { i: "99" });
  const foreign = file("34");
  foreign.upsert.push(rec("e:35:0", { x: 1 }));
  const huge = { ...file("36"), upsert: Array.from({ length: 2001 }, (_, n) => rec(`e:36:${n}`, {})) };
  const gap = file("37", { blocks: 2 });
  gap.upsert = gap.upsert.filter((r) => r.id !== "e:37:0");
  const { kino: k, hits } = setup({ 31: tampered, 32: sealTitle(other), 33: sealTitle(other), 34: sealTitle(foreign), 36: sealTitle(huge), 37: sealTitle(gap) });
  for (const id of ["31", "33", "34", "36", "37", "abc", "../31"]) assert.equal(await ensureTitle(id, OPT), "missing", id);
  assert.equal(await k.catalog.count(), 0);
  assert.equal(hits.length, 5); // the two bad ids were never requested
});

test("two calls at once make one request", async () => {
  const { hits } = setup({ 41: sealTitle(file("41")) });
  const [a, b] = await Promise.all([ensureTitle("41", OPT), ensureTitle("41", OPT)]);
  assert.deepEqual([a, b], ["updated", "updated"]);
  assert.equal(hits.length, 1);
});

test("a failed download sets no floor: the next call downloads at once", async () => {
  const files = {};
  const { hits } = setup(files);
  assert.equal(await ensureTitle("51", OPT), "missing");
  files[51] = sealTitle(file("51"));
  assert.equal(await ensureTitle("51", OPT), "updated");
  assert.equal(hits.length, 2);
});

test("a file not newer than the stored blocks writes nothing: fresh when fresh, else kept", async () => {
  const { kino: k0, hits } = setup({ 52: sealTitle(file("52", { sv: 4 })), 53: sealTitle(file("53", { sv: 3 })) });
  let writes = 0;
  const k = { ...k0, catalog: { ...k0.catalog, upsert: (x) => (writes++, k0.catalog.upsert(x)), remove: (x) => (writes++, k0.catalog.remove(x)) } };
  globalThis.kino = k;
  assert.equal(await ensureTitle("52", OPT), "updated");
  const real = Date.now;
  Date.now = () => real() + 11 * 60000;
  try {
    writes = 0;
    assert.equal(await ensureTitle("52", { ...OPT, force: true }), "fresh");
    assert.equal(hits.length, 2);
    assert.equal(writes, 0);
    await k.catalog.upsert([rec("t:53", { k: "s", t: "Title 53", eb: 1, sv: 7 }, "Title 53"), rec("e:53:0", { "1.1": [server(9)], sv: 5 })]);
    const before = await k.catalog.get(["e:53:0"]);
    writes = 0;
    assert.equal(await ensureTitle("53", OPT), "kept");
    assert.equal(writes, 0);
    assert.deepEqual(await k.catalog.get(["e:53:0"]), before);
  } finally { Date.now = real; }
});

test("a host that hangs does not use up the time of the next one", async () => {
  const { hits } = setup({ 54: sealTitle(file("54")) }, { hang: ROUTER });
  const t0 = Date.now();
  assert.equal(await ensureTitle("54", { ...OPT, timeoutMs: 2000, hosts: [ROUTER, REL] }), "updated");
  assert.ok(Date.now() - t0 < 2000);
  assert.deepEqual(hits.map((h) => h.slice(0, 20)), [ROUTER.slice(0, 20), REL.slice(0, 20)]);
});
