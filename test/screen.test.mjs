// MegaVideo's screen around the standard one (src/std): the resolver gate, the catalog gate (sync's step), the tabs; and the
// setup and the settings status.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import { createKino } from "../sdk/kino-shim.mjs";
import { resetHome } from "../src/data/home.js";
import { checkScreenTree } from "../sdk/screen.mjs";
import { key, release } from "./helpers.mjs";
import { screen, screenEvent, setupStatus, setupRun, settingsStatus, section } from "../src/plugin.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(readFileSync(join(root, "kino-plugin.json"), "utf8"));
const RESOLVER = "xuper-plugin/kino-plugin-kino-resolver";
const installed = { [RESOLVER]: true };
const PRE = [["https://voe.test/e/", "voe.test", null]];
const IMG = ["https://img.test/p/"];
const movie = (n) => ({ i: String(n), k: "m", tm: 900000 + Number(n), t: `Peli ${n}`, y: 2000, g: [15], p: [0, `${n}.jpg`], s: [[0, `m${n}`, "L8"]] });
const serie = (n) => ({ i: String(n), k: "s", tm: 900000 + Number(n), t: `Serie ${n}`, y: 2010, g: [15], p: [0, `${n}.jpg`], e: [[1, 1, [[0, `s${n}`, "L8"]]]] });
const TITLES = [...Array.from({ length: 9 }, (_, n) => movie(n + 1)), serie(10), serie(11)];

let dir;
test.before(() => { dir = mkdtempSync(join(tmpdir(), "mv-screen-")); });
test.after(() => { delete globalThis.kino; rmSync(dir, { recursive: true, force: true }); });

/** A kino with the release published but nothing downloaded; `lang` es by default. */
function fresh({ lang, broken = false, chunk = false, catalogFreeBytes } = {}) {
  resetHome(); // the home data in memory is the module's: a new kino starts with none
  const rel = release();
  const part = rel.put("base-1-part-00.json.gz.enc", { v: 1, type: "base", base: 1, part: 0, parts: 1, seq: 5, pre: PRE, img: IMG, titles: TITLES }, { titles: TITLES.length });
  rel.setIndex({ schema: 1, cipher: "aes-256-gcm", head: 5, at: "2026-12-01T00:00:00Z", base: { id: 1, seq: 5, parts: [part] }, chunks: [], oldest: 5 });
  if (chunk) pendingChunk(rel, part);
  const fetchImpl = broken ? async () => new Response("no", { status: 500 }) : rel.fetchImpl;
  const { kino } = createKino(manifest, { fetchImpl, storageFile: join(dir, `s-${randomBytes(4).toString("hex")}.json`), ...(lang ? { lang } : {}), ...(catalogFreeBytes ? { catalogFreeBytes } : {}) });
  globalThis.kino = { ...kino, secret: () => key };
  return { rel, kino: globalThis.kino, part, publish: () => pendingChunk(rel, part) };
}

/** The index with a chunk (seq 6..7: a second copy for title 1) after the base. */
function pendingChunk(rel, part) {
  const c = rel.put("chunk-1-6-7.json.gz.enc", { v: 1, type: "chunk", n: 1, from: 6, to: 7, pre: PRE, img: IMG, titles: [{ i: "99", k: "m", tm: 900099, t: "Peli 99", y: 2001, g: [15], p: [0, "99.jpg"] }], servers: [["1", null, null, 0, "m1b", "E4", 1], ["99", null, null, 0, "m99", "L8", 1]] }, { n: 1, from: 6, to: 7, sealed: false });
  rel.setIndex({ schema: 1, cipher: "aes-256-gcm", head: 7, at: "2026-12-02T00:00:00Z", base: { id: 1, seq: 5, parts: [part] }, chunks: [c], oldest: 6 });
}

const nodes = (t, out = []) => {
  if (Array.isArray(t)) { for (const x of t) nodes(x, out); return out; }
  if (!t || typeof t !== "object") return out;
  if (typeof t.type === "string") out.push(t);
  for (const v of Object.values(t)) if (v && typeof v === "object") nodes(v, out);
  return out;
};
const main = { name: "main", params: {} };
/** The state of a section with its data read (its nav event, then the timer that loads it). */
async function onSection(state, section) {
  state = { ...state, ...((await screenEvent({ name: "nav." + section, state, route: main, device: "phone" })) || {}).state };
  return { ...state, ...((await screenEvent({ name: "homeTick", state, route: main, device: "phone" })) || {}).state };
}
const open = (state = {}) => screenEvent({ name: "open", state, route: main, device: "phone" });
/** Runs the gate's timer until the catalog is ready; returns the last state. */
async function tickUntilReady(state) {
  for (let n = 0; n < 200; n++) {
    const r = await screenEvent({ name: "syncTick", state, route: main, device: "phone" });
    state = { ...state, ...r.state };
    if (!state.syncing) return { state, ticks: n + 1 };
  }
  assert.fail("never ready");
}

test("without the resolver: std's install gate first, whatever the catalog state", async () => {
  fresh();
  const all = nodes(await screen({ state: { ready: true, syncing: true }, device: "phone", installed: { [RESOLVER]: false } }));
  assert.ok(all.some((n) => n.onPressed && n.onPressed.go && n.onPressed.go.installPlugin));
});

test("with the resolver and no catalog: `open` starts the preparation by itself, the gate shows its progress", async () => {
  fresh();
  const r = await open();
  assert.equal(r.state.ready, true);
  assert.equal(r.state.syncing, true);
  const tree = await screen({ state: { ...r.state, progress: 0.4 }, device: "phone", installed, route: main });
  const all = nodes(tree);
  const bar = all.find((n) => n.type === "LinearProgressIndicator");
  assert.ok(bar && bar.value === 0.4);
  assert.equal(bar.labelText, "Preparando el catálogo… 40 %");
  assert.equal(bar.labelTextEn, "Preparing the catalog… 40 %");
  assert.ok(JSON.stringify(tree).includes('"event":"syncTick"'), "the timer ticks syncTick");
});

test("the timer's ticks advance the preparation until the tabs show", async () => {
  fresh();
  let state = (await open()).state;
  const first = await screenEvent({ name: "syncTick", state, route: main, device: "phone" });
  assert.ok(first.state && typeof first.state.progress === "number", "a tick reports progress");
  const { state: end } = await tickUntilReady(state);
  assert.equal(end.syncing, false);
  assert.equal(end.ready, true);
  const all = nodes(await screen({ state: end, device: "phone", installed, route: main }));
  assert.ok(!all.some((n) => n.type === "LinearProgressIndicator"), "no gate");
  assert.ok(all.some((n) => n.type === "Image" && n.alt === "MegaVideo"), "the bar's wordmark");
});

test("with the catalog ready, `open` loads the tab rows from it (movies, then series on its tab)", async () => {
  fresh();
  const { state } = await tickUntilReady((await open()).state);
  const r = await open();
  assert.equal(r.state.ready, true);
  assert.ok(!r.state.syncing);
  const sec = await section();
  assert.ok(sec.rows.length > 0, "section answers the first tab's content, not empty");
});

test("a failed preparation offers Retry; Retry starts it again", async () => {
  fresh({ broken: true });
  let state = (await open()).state;
  const r = await screenEvent({ name: "syncTick", state, route: main, device: "phone" });
  assert.equal(r.state.syncing, false);
  assert.equal(r.state.syncFailed, true);
  const all = nodes(await screen({ state: { ...state, ...r.state }, device: "phone", installed, route: main }));
  assert.ok(all.some((n) => n.onPressed === "download"));
  const again = await screenEvent({ name: "download", state: { ...state, ...r.state }, route: main });
  assert.equal(again.state.syncing, true);
  assert.equal(again.state.syncFailed, false);
});

test("setupStatus: not ready with its text until the catalog is there, then ready; setupRun goes up to 1", async () => {
  fresh();
  const s0 = await setupStatus();
  assert.equal(s0.ready, false);
  assert.equal(s0.label, "Catálogo sin preparar");
  let last = -1, r;
  for (let n = 0; n < 200; n++) {
    r = await setupRun();
    assert.ok(r.progress >= last - 1e-9 && r.progress <= 1, "progress " + r.progress);
    last = r.progress;
    if (r.done) break;
    assert.equal(typeof r.label, "string");
    const s = await setupStatus();
    assert.equal(s.ready, false);
    assert.ok(typeof s.label === "string" && s.label.length);
  }
  assert.equal(r.done, true);
  assert.equal(r.progress, 1);
  assert.deepEqual(await setupStatus(), { ready: true });
});

test("setupRun with the release unreachable throws a readable error", async () => {
  fresh({ broken: true });
  await assert.rejects(setupRun(), (e) => typeof e.userMessage === "string" && e.userMessage.length > 0);
});

test("settingsStatus indexStatus: how many movies and series", async () => {
  fresh();
  await tickUntilReady((await open()).state);
  assert.deepEqual(await settingsStatus("indexStatus"), { text: "9 películas, 2 series", textEn: "9 movies, 2 series" });
});

test("the manifest has its own theme and color", () => {
  assert.match(manifest.color, /^#[0-9A-Fa-f]{6}$/);
  for (const k of ["accent", "onAccent", "background", "surface", "highlight"]) assert.match(manifest.theme[k], /^#[0-9A-Fa-f]{6}$/);
});

test("a ready catalog with a chunk pending: `open` shows the rows at once; the catchUp ticks apply the chunk", async () => {
  const { kino, publish } = fresh();
  await tickUntilReady((await open()).state);
  publish();
  kino.storage.remove("nextRead");
  const r = await open();
  assert.equal(r.state.ready, true);
  assert.ok(!r.state.syncing, "no gate");
  assert.equal(r.state.catchUp, true);
  assert.equal(kino.storage.get("seq"), "5", "nothing applied inside open");
  const tree = await screen({ state: r.state, device: "phone", installed, route: main });
  assert.ok(JSON.stringify(tree).includes('"event":"catchUp"'), "a catchUp timer");
  let state = r.state;
  for (let n = 0; n < 20 && state.catchUp; n++) state = { ...state, ...(await screenEvent({ name: "catchUp", state, route: main, device: "phone" })).state };
  assert.equal(state.catchUp, false);
  assert.equal(kino.storage.get("seq"), "7");
  const after = await screen({ state, device: "phone", installed, route: main });
  assert.ok(!JSON.stringify(after).includes('"event":"catchUp"'));
});

test("a reinstall (the catalog no longer ready) shows the gate again", async () => {
  const { kino } = fresh();
  await tickUntilReady((await open()).state);
  kino.storage.remove("seq");
  const r = await open();
  assert.equal(r.state.syncing, true);
});

test("the gate ends as soon as the base is in, even with chunks pending; setupRun never goes back", async () => {
  fresh({ chunk: true });
  const { state, } = await tickUntilReady((await open()).state);
  assert.equal(state.syncing, false);
  assert.equal(state.catchUp, true);
  fresh({ chunk: true });
  let last = -1, r;
  for (let n = 0; n < 200; n++) {
    r = await setupRun();
    assert.ok(r.progress >= last - 1e-9, `progress went back: ${last} -> ${r.progress}`);
    last = r.progress;
    if (r.done) break;
  }
  assert.equal(r.done, true);
  assert.deepEqual(await setupStatus(), { ready: true });
});

test("the gate shows the step's label, and an indeterminate bar until the first progress", async () => {
  fresh();
  const t0 = nodes(await screen({ state: { ready: true, syncing: true, progress: 0, label: "Descargando…" }, device: "phone", installed, route: main }));
  const bar = t0.find((n) => n.type === "LinearProgressIndicator");
  assert.equal(bar.value, undefined);
  assert.ok(t0.some((n) => n.type === "Text" && n.text === "Descargando…"), "the step's label");
});

const gateTicks = async (state) => (await tickUntilReady({ ...state, syncing: true })).state;

test("a catch-up tick whose step takes a new base imports it over the catalog behind the rows: no gate", async () => {
  const { kino, rel } = fresh();
  await tickUntilReady((await open()).state);
  rel.setIndex({ ...rel.index, head: 100, base: { id: 2, seq: 100, parts: rel.index.base.parts }, oldest: 100 }); // too far behind a new base: the next step imports it in place
  kino.storage.remove("nextRead");
  const o = await open();
  assert.ok(!o.state.syncing, "open stays local");
  const t = await screenEvent({ name: "catchUp", state: o.state, route: main, device: "phone" });
  assert.ok(!t.state.syncing, "no gate: the rows stay");
  assert.equal(t.state.catchUp, true);
  let state = { ...o.state, ...t.state };
  for (let n = 0; n < 100 && state.catchUp; n++) { const r = await screenEvent({ name: "catchUp", state, route: main, device: "phone" }); assert.ok(!r.state.syncing); state = { ...state, ...r.state }; }
  assert.equal(kino.storage.get("baseId"), "2");
});

test("`open` never reads the index (no network wait); the first catchUp tick does when it is stale", async () => {
  const { kino, rel } = fresh();
  await tickUntilReady((await open()).state);
  kino.storage.remove("nextRead");
  rel.reset();
  const o = await open();
  assert.equal(o.state.catchUp, true);
  assert.equal(rel.fetches["index-v3.json"], undefined);
  await screenEvent({ name: "catchUp", state: o.state, route: main, device: "phone" });
  assert.equal(rel.fetches["index-v3.json"], 1);
});

test("when the catch-up ends having applied changes, the rows reload and the new title shows", async () => {
  const { kino, publish } = fresh();
  let state = (await tickUntilReady((await open()).state)).state;
  state = await onSection(state, "kind.m");
  const before = JSON.stringify(await screen({ state, device: "phone", installed, route: main }));
  assert.ok(!before.includes("Peli 99"));
  publish();
  kino.storage.remove("nextRead");
  state = { ...state, ...(await open()).state };
  for (let n = 0; n < 20 && state.catchUp; n++) state = { ...state, ...(await screenEvent({ name: "catchUp", state, route: main, device: "phone" })).state };
  assert.equal(state.catchUp, false);
  assert.equal(state.homeLoad, true, "the data is read again");
  state = { ...state, ...((await screenEvent({ name: "homeTick", state, route: main, device: "phone" })) || {}).state };
  const fin = JSON.stringify(await screen({ state, device: "phone", installed, route: main }));
  assert.ok(fin.includes("Peli 99"));
});

// ---- final fix wave ----

test("the manifest asks for apiVersion 35 (Kino 0.9.94: catalogLarge)", () => {
  assert.equal(manifest.apiVersion, 35);
  assert.equal(manifest.catalogLarge, true);
});

test("low free space: the gate, setupRun and setupStatus say \"Libera espacio: MegaVideo necesita unos 500 MB libres\"", async () => {
  let free = 0;
  fresh({ catalogFreeBytes: () => free });
  let state = (await open()).state;
  let r;
  for (let n = 0; n < 5; n++) { r = await screenEvent({ name: "syncTick", state, route: main, device: "phone" }); state = { ...state, ...r.state }; if (!state.syncing) break; }
  assert.equal(state.syncFailed, true);
  assert.equal(r.toast.text, "Libera espacio: MegaVideo necesita unos 500 MB libres");
  assert.equal(r.toast.textEn, "Free up space: MegaVideo needs about 500 MB free");
  const all = nodes(await screen({ state, device: "phone", installed, route: main }));
  assert.ok(all.some((n) => n.type === "Text" && n.text === "Libera espacio: MegaVideo necesita unos 500 MB libres"));
  assert.ok(all.some((n) => n.onPressed === "download"));
  await assert.rejects(setupRun(), (e) => e.userMessage === "Libera espacio: MegaVideo necesita unos 500 MB libres");
  assert.equal((await setupStatus()).label, "Libera espacio: MegaVideo necesita unos 500 MB libres");
  free = 600 * 1024 * 1024;
  await setupRun();
  assert.notEqual((await setupStatus()).label, "Libera espacio: MegaVideo necesita unos 500 MB libres");
});

test("while preparing the gate keeps a Retry; Retry renames the timer (Kino switches one off by name) and its ticks work", async () => {
  fresh();
  const state = (await open()).state;
  const t0 = await screen({ state, device: "phone", installed, route: main });
  assert.ok(nodes(t0).some((n) => n.onPressed === "download"), "Retry while preparing");
  assert.deepEqual(t0.every, [{ ms: 1000, event: "syncTick" }]);
  const again = await screenEvent({ name: "download", state, route: main });
  const s1 = { ...state, ...again.state };
  assert.equal(s1.syncing, true);
  const t1 = await screen({ state: s1, device: "phone", installed, route: main });
  // as Kino reads it: an event name is ^[A-Za-z0-9._~-]{1,128}$, a bad one is dropped (no timer at all)
  const checked = checkScreenTree(t1);
  assert.deepEqual(checked.every, [{ ms: 1000, event: "syncTick.1" }], checked.dropped.join(" | "));
  assert.ok(!checked.dropped.some((l) => /every/.test(l)), checked.dropped.join(" | "));
  assert.deepEqual(checkScreenTree(t0).every, [{ ms: 1000, event: "syncTick" }]);
  const tick = await screenEvent({ name: "syncTick.1", state: s1, route: main, device: "phone" });
  assert.ok(tick.state && typeof tick.state.progress === "number", "the renamed tick steps");
  const s2 = { ...s1, ...(await screenEvent({ name: "download", state: s1, route: main })).state };
  assert.deepEqual(checkScreenTree(await screen({ state: s2, device: "phone", installed, route: main })).every, [{ ms: 1000, event: "syncTick.2" }]);
});

test("with Kino's steadyTimers cap the gate and catch-up timers are steady", async () => {
  fresh();
  const state = (await open()).state;
  const caps = ["steadyTimers"];
  const t0 = await screen({ state, device: "phone", installed, route: main, caps });
  assert.deepEqual(t0.every, [{ ms: 1000, event: "syncTick", steady: true }]);
  const s1 = { ...state, ...(await screenEvent({ name: "download", state, route: main })).state };
  assert.deepEqual((await screen({ state: s1, device: "phone", installed, route: main, caps })).every, [{ ms: 1000, event: "syncTick.1", steady: true }]);
  const importing = { ...state, syncing: false, syncFailed: false, catchUp: true, importing: true };
  const t = await screen({ state: importing, device: "phone", installed, route: main, caps });
  assert.deepEqual(t.every.filter((e) => e.event === "catchUp"), [{ ms: 1000, event: "catchUp", steady: true }]);
  const idle = await screen({ state: { ...importing, importing: false }, device: "phone", installed, route: main, caps });
  assert.deepEqual(idle.every.filter((e) => e.event === "catchUp"), [{ ms: 2500, event: "catchUp", steady: true }]);
});

test("with Kino's lifecycle cap the first catch-up step runs as soon as the rows are drawn, not after the timer", async () => {
  fresh();
  const state = (await open()).state;
  const importing = { ...state, syncing: false, syncFailed: false, catchUp: true, importing: true };
  const t = await screen({ state: importing, device: "tv", installed, route: main, caps: ["lifecycle"] });
  assert.equal(t.lifecycle && t.lifecycle.ready, "catchUp");
  assert.ok(t.every.some((e) => e.event === "catchUp"), "the timer stays for the steps after it");
  assert.equal((await screen({ state: importing, device: "tv", installed, route: main })).lifecycle, undefined, "an older Kino: no lifecycle");
  assert.equal((await screen({ state: { ...importing, catchUp: false }, device: "tv", installed, route: main, caps: ["lifecycle"] })).lifecycle, undefined, "nothing to catch up");
});

test("without the cap the timers carry no steady key", async () => {
  fresh();
  const state = (await open()).state;
  assert.deepEqual((await screen({ state, device: "phone", installed, route: main, caps: ["immersive"] })).every, [{ ms: 1000, event: "syncTick" }]);
  const importing = { ...state, syncing: false, syncFailed: false, catchUp: true, importing: true };
  const t = await screen({ state: importing, device: "phone", installed, route: main });
  assert.deepEqual(t.every.filter((e) => e.event === "catchUp"), [{ ms: 1000, event: "catchUp" }]);
});

test("a section's genre row opens that genre in that kind (browse:g:m:<code> / browse:g:s:<code>)", async () => {
  fresh();
  const { state } = await tickUntilReady((await open()).state);
  const movies = JSON.stringify(await screen({ state: await onSection(state, "kind.m"), device: "phone", installed, route: main }));
  assert.ok(movies.includes('"browse:g:m:15"'), "movies ref");
  assert.ok(!movies.includes('"browse:g:a:15"'));
  const series = JSON.stringify(await screen({ state: await onSection(state, "kind.s"), device: "phone", installed, route: main }));
  assert.ok(series.includes('"browse:g:s:15"'), "series ref");
});

test("the catch-up step is short (3 s): a big chunk takes several ticks and the screen stays free", async () => {
  const { kino, rel, part } = fresh();
  const state = (await tickUntilReady((await open()).state)).state;
  const many = Array.from({ length: 1200 }, (_, n) => 200 + n);
  const c = rel.put("chunk-1-6-7.json.gz.enc", { v: 1, type: "chunk", n: 1, from: 6, to: 7, pre: PRE, img: IMG,
    titles: many.map((i) => ({ i: String(i), k: "m", tm: 900000 + Number(i), t: `Peli ${i}`, y: 2001, g: [15], p: [0, `${i}.jpg`] })),
    servers: many.map((i) => [String(i), null, null, 0, `m${i}`, "L8", 1]) }, { n: 1, from: 6, to: 7, sealed: false });
  rel.setIndex({ ...rel.index, head: 7, chunks: [c], oldest: 6 });
  kino.storage.remove("nextRead");
  const real = Date.now;
  let extra = 0;
  Date.now = () => real() + extra;
  globalThis.kino = { ...kino, catalog: { ...kino.catalog, upsert: (...a) => { extra += 2000; return kino.catalog.upsert(...a); } } };
  try {
    const o = await open();
    await screenEvent({ name: "catchUp", state: { ...state, ...o.state }, route: main, device: "phone" }); // downloads and keeps the chunk
    const r = await screenEvent({ name: "catchUp", state: { ...state, ...o.state }, route: main, device: "phone" });
    assert.equal(r.state.catchUp, true);
    assert.match(kino.storage.get("importCursor"), /:1000$/, "two calls of 500 records in 3 s (10 s would do five)");
  } finally { Date.now = real; }
  assert.ok(part);
});

test("a catch-up tick reads the index at most once, even with a read owed and the index not answering", async () => {
  const { kino, rel } = fresh();
  const state = (await tickUntilReady((await open()).state)).state;
  kino.storage.set("refreshDue", "1");
  let reads = 0;
  globalThis.kino = { ...kino, fetch: async (u, o) => {
    if (String(u).endsWith("index-v3.json")) { reads++; throw Object.assign(new Error("timeout"), { code: "timeout" }); } return kino.fetch(u, o); } };
  await screenEvent({ name: "catchUp", state, route: main, device: "phone" });
  assert.equal(reads, 3, "one read: each of the three hosts asked once");
  assert.ok(rel);
});

test("a chunk that brings a live copy for a title hidden here (noCopy) clears that entry; a title with no new copy stays hidden", async () => {
  const { kino, publish } = fresh();
  let state = (await tickUntilReady((await open()).state)).state;
  kino.storage.set("noCopy", JSON.stringify([["1", Date.now()], ["2", Date.now()]])); // the chunk adds a live copy of title 1 only
  publish();
  kino.storage.remove("nextRead");
  state = { ...state, ...(await open()).state };
  for (let n = 0; n < 20 && state.catchUp; n++) state = { ...state, ...(await screenEvent({ name: "catchUp", state, route: main, device: "phone" })).state };
  assert.deepEqual(JSON.parse(kino.storage.get("noCopy")).map((x) => x[0]), ["2"]);
});
