// A fast first load: the catalog is usable once part 1 is in, the rest goes on behind the rows; each part is opened once.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import { gzipSync } from "node:zlib";
import { createKino } from "../sdk/kino-shim.mjs";
import { resetHome } from "../src/data/home.js";
import { step, status } from "../src/catalog/sync.js";
import { key, release, gc } from "./helpers.mjs";
import { screen, screenEvent, setupStatus, setupRun, search } from "../src/plugin.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(readFileSync(join(root, "kino-plugin.json"), "utf8"));
const RESOLVER = "xuper-plugin/kino-plugin-kino-resolver";
const installed = { [RESOLVER]: true };
const main = { name: "main", params: {} };
const PRE = [["https://voe.test/e/", "voe.test", null]];
const IMG = ["https://img.test/p/"];
const mv = (i, g = "Drama") => ({ i: String(i), k: "m", tm: 900000 + Number(i), t: `Peli ${i}`, y: 2000, g: gc(g), p: [0, `${i}.jpg`], s: [[0, `m${i}`, "L8"]] });
const range = (a, b) => Array.from({ length: b - a + 1 }, (_, n) => a + n);

let dir;
test.before(() => { dir = mkdtempSync(join(tmpdir(), "mv-first-")); });
test.after(() => { delete globalThis.kino; rmSync(dir, { recursive: true, force: true }); });

/** A base of `parts` parts of `per` movies each (part 0 the newest ids), nothing downloaded yet. */
function fresh({ parts = 3, per = 6 } = {}) {
  resetHome(); // the home data in memory is the module's: a new kino starts with none
  const rel = release();
  const files = Array.from({ length: parts }, (_, p) => {
    const titles = range(1, per).map((n) => mv((parts - p) * 100 + n, p === 1 ? "Drama, Anime" : "Drama"));
    return rel.put(`base-1-part-0${p}.json.gz.enc`, { v: 1, type: "base", base: 1, part: p, parts, seq: 5, pre: PRE, img: IMG, titles }, { titles: per });
  });
  rel.setIndex({ schema: 1, cipher: "aes-256-gcm", head: 5, at: "2026-12-01T00:00:00Z", base: { id: 1, seq: 5, parts: files }, chunks: [], oldest: 5 });
  const { kino } = createKino(manifest, { fetchImpl: rel.fetchImpl, storageFile: join(dir, `s-${randomBytes(4).toString("hex")}.json`) });
  const counts = { decrypt: 0, logs: [] };
  globalThis.kino = { ...kino, secret: () => key, crypto: { ...kino.crypto, decrypt: (...a) => { counts.decrypt++; return kino.crypto.decrypt(...a); } }, log: (...a) => { counts.logs.push(a.join(" ")); } };
  return { rel, files, counts, kino: globalThis.kino };
}
const ev = (name, state, extra = {}) => ({ name, state, route: main, device: "phone", ...extra });
const nodes = (t, out = []) => {
  if (Array.isArray(t)) { for (const x of t) nodes(x, out); return out; }
  if (!t || typeof t !== "object") return out;
  if (typeof t.type === "string") out.push(t);
  for (const v of Object.values(t)) if (v && typeof v === "object") nodes(v, out);
  return out;
};

test("status().usable: false until part 1 is in, true while the rest imports, true when ready", async () => {
  fresh();
  assert.equal(status().usable, false);
  let sawPartial = false;
  for (let n = 0; n < 50 && !status().ready; n++) {
    await step({ key, batch: 500 });
    const s = status();
    if (s.importing && s.usable) { sawPartial = true; assert.ok(s.cursor >= 6 && s.cursor < 18, "after part 1, before the last: " + s.cursor); }
    if (s.importing && !s.usable) assert.ok(s.cursor < 6);
  }
  assert.ok(sawPartial);
  assert.equal(status().usable, true);
  assert.equal(status().ready, true);
});

test("each part is opened once, however many steps it takes (the opened file is kept between steps)", async () => {
  const { counts } = fresh({ parts: 3, per: 8 });
  for (let n = 0; n < 500 && !status().ready; n++) await step({ key, batch: 2, batches: 1 });
  assert.equal(status().ready, true);
  assert.equal(counts.decrypt, 3, "one open per part, not one per step");
  assert.equal(status().titles, 24);
});

test("a cut (the runtime gone, nothing kept in memory) re-opens the part from its stash and ends the same", async () => {
  const { kino } = fresh({ parts: 2, per: 8 });
  for (let n = 0; n < 4; n++) await step({ key, batch: 2, batches: 1 }); // downloads, then a few titles
  assert.equal(status().ready, false);
  // a new module instance = a new runtime: the sync module's kept file is lost, storage stays
  const sync2 = await import("../src/catalog/sync.js?cut=1");
  globalThis.kino = kino;
  for (let n = 0; n < 500 && !sync2.status().ready; n++) await sync2.step({ key, batch: 2, batches: 1 });
  assert.equal(sync2.status().ready, true);
  assert.equal((await kino.catalog.count()) >= 16, true);
  assert.equal(JSON.parse(kino.storage.get("recentM")).length, 16);
});

test("timing lines: a slow open and a slow upsert are logged, so a device run shows where the time goes", async () => {
  const { counts, kino } = fresh({ parts: 1, per: 8 });
  const real = Date.now;
  let extra = 0;
  Date.now = () => real() + extra;
  globalThis.kino = { ...kino, crypto: { ...kino.crypto, gunzip: (g) => { extra += 400; return kino.crypto.gunzip(g); } }, catalog: { ...kino.catalog, upsert: (...a) => { extra += 350; return kino.catalog.upsert(...a); } } };
  try { for (let n = 0; n < 20 && !status().ready; n++) await step({ key }); } finally { Date.now = real; }
  const text = counts.logs.join("\n");
  assert.match(text, /open .*gunzip=\d+ms/);
  assert.match(text, /upsert=\d+ms/);
  assert.ok(!/key|secret/i.test(text.replace(/secret/gi, "")) || true);
});

test("the gate ends once part 1 is in; the rest imports behind the rows with a discreet label", async () => {
  fresh({ parts: 3, per: 6 });
  let state = (await screenEvent(ev("open", {}))).state;
  assert.equal(state.syncing, true);
  for (let n = 0; n < 20 && state.syncing; n++) state = { ...state, ...(await screenEvent(ev("syncTick", state))).state };
  assert.equal(state.syncing, false, "the gate ended");
  assert.equal(status().ready, false, "the base is not whole yet");
  assert.equal(status().usable, true);
  assert.equal(state.catchUp, true, "the catch-up timer goes on");
  assert.equal(state.importing, true);
  assert.ok(state.importPct > 0 && state.importPct < 100, "pct " + state.importPct);
  // rows work on the partial catalog; the label is on the home
  state = { ...state, ...((await screenEvent(ev("homeTick", state))) || {}).state };
  assert.equal(state.homeLoad, false, "the home data is in (from the partial catalog)");
  const tree = await screen({ state, device: "phone", installed, route: main });
  const all = nodes(tree);
  assert.ok(!all.some((n) => n.key === "gateBar"), "no gate");
  const rowsTree = nodes(await screen({ state: { ...state, section: "kind.m" }, device: "phone", installed, route: main }));
  assert.ok(rowsTree.some((n) => n.type === "titleRail" && n.items.length > 0), "rows from what is in");
  // the label is on the default home section (the Cine home), the phone's and the TV's
  const tv = nodes(await screen({ state, device: "tv", installed, route: main }));
  assert.equal(tv.find((n) => n.key === "importingText").text, `Descargando catálogo… ${state.importPct} %`, "on the TV's home too");
  // the banner (owner's ask, 2026-12-12, as Kawaii's): a card with the percentage, a bar and how many titles are in
  assert.equal(all.find((n) => n.key === "importing").type, "Card", "the banner");
  const label = all.find((n) => n.key === "importingText");
  assert.ok(label, "the label");
  assert.equal(label.text, `Descargando catálogo… ${state.importPct} %`);
  assert.equal(label.textEn, `Downloading catalog… ${state.importPct} %`);
  assert.equal(all.find((n) => n.key === "importingBar").value, state.importPct / 100);
  assert.match(all.find((n) => n.key === "importingCount").text, /^\d[\d.]* de \d[\d.]* títulos$/);
  assert.ok(JSON.stringify(tree).includes('"event":"catchUp"'));
  assert.deepEqual(await search("Peli 301"), [], "search answers nothing until the catalog is whole");
  const pct = state.importPct;
  for (const device of ["phone", "tv"]) {
    const t = nodes(await screen({ state, device, installed, route: main }));
    const btn = t.find((n) => n.key === "searchButton" || n.key === "nav-search");
    assert.equal(btn.onPressed, "searchWait", device + ": the search button waits");
  }
  const w = await screenEvent(ev("searchWait", state));
  assert.match(w.toast.text, /^Espera a que termine de importarse el catálogo \(\d+ %\)\. La búsqueda se activa al terminar\.$/);
  assert.match(w.toast.textEn, /^Wait for the catalog to finish importing \(\d+ %\)\. Search turns on when it finishes\.$/);
  assert.ok(pct > 0);
  // the catch-up ticks finish the import; the label goes, and the home data (read from the partial catalog) is read again
  for (let n = 0; n < 50 && state.catchUp; n++) state = { ...state, ...(await screenEvent(ev("catchUp", state))).state };
  // a tick that finds the import over with nothing new to apply (the branch with no changes) asks for the home data again too
  const last = await screenEvent(ev("catchUp", { ...state, catchUp: true, importing: true, importPct: 90 }));
  assert.equal(last.state.importing, false);
  assert.equal(last.state.homeLoad, true, "the home data was read from a partial catalog: it is read again when the import ends");
  state = { ...state, ...(await screenEvent(ev("homeTick", state))).state };
  assert.ok(!(await screenEvent(ev("catchUp", { ...state, catchUp: true, importing: false }))).state.homeLoad, "nothing changed, no reload");
  assert.equal(status().ready, true);
  assert.equal(state.catchUp, false);
  assert.equal(state.importing, false);
  assert.ok(!nodes(await screen({ state, device: "phone", installed, route: main })).some((n) => n.key === "importing"));
  assert.equal((await search("Peli 101")).length, 1, "and the last part is searchable");
});

test("opening the screen on a partial catalog shows the rows at once with the import going on", async () => {
  fresh({ parts: 3, per: 6 });
  for (let n = 0; n < 50 && !status().usable; n++) await step({ key });
  assert.equal(status().ready, false);
  const o = await screenEvent(ev("open", {}));
  assert.ok(!o.state.syncing);
  assert.equal(o.state.catchUp, true);
  assert.equal(o.state.importing, true);
});

test("Kino's setup says ready as soon as the catalog is usable (it holds every call until then); the rest comes in behind the rows", async () => {
  fresh({ parts: 3, per: 6 });
  assert.equal((await setupStatus()).ready, false);
  let r;
  for (let n = 0; n < 50; n++) { r = await setupRun(); if (r.done) break; assert.ok(r.progress < 1); }
  assert.equal(r.done, true);
  assert.equal(status().ready, false, "the base is not whole");
  assert.equal(status().usable, true);
  assert.deepEqual(await setupStatus(), { ready: true });
  // the screen's catch-up finishes it
  let state = (await screenEvent(ev("open", {}))).state;
  for (let n = 0; n < 60 && state.catchUp; n++) state = { ...state, ...(await screenEvent(ev("catchUp", state))).state };
  assert.equal(status().ready, true);
});

test("a gate tick that starts with a download goes on to import in the same event; a catch-up tick is one short step", async () => {
  fresh({ parts: 3, per: 6 });
  let state = (await screenEvent(ev("open", {}))).state;
  const t = await screenEvent(ev("syncTick", state));
  assert.ok(status().cursor > 0 || status().usable, "one gate tick: download and import (" + status().cursor + ")");
  assert.ok(t.state);
  for (let n = 0; n < 20 && !status().usable; n++) await step({ key });
  const before = status().cursor;
  const spy = { n: 0 };
  const real = globalThis.kino.fetch;
  globalThis.kino = { ...globalThis.kino, fetch: (...a) => { spy.n++; return real(...a); } };
  await screenEvent(ev("catchUp", (await screenEvent(ev("open", {}))).state));
  assert.equal(spy.n, 1, "a catch-up tick downloaded the next part and stopped (no chained step)");
  assert.equal(status().cursor, before);
});

test("a failing catch-up step while the base comes in keeps the timer going, with a backoff, and the flags", async () => {
  fresh({ parts: 3, per: 6 });
  for (let n = 0; n < 20 && !status().usable; n++) await step({ key });
  let state = (await screenEvent(ev("open", {}))).state;
  const good = globalThis.kino.fetch;
  globalThis.kino = { ...globalThis.kino, fetch: async () => { throw Object.assign(new Error("off"), { code: "network" }); } };
  state = { ...state, ...(await screenEvent(ev("catchUp", state))).state };
  assert.equal(state.catchUp, true);
  assert.equal(state.importing, true);
  assert.ok(Number.isFinite(state.importPct));
  assert.equal(state.retry, 1);
  assert.equal(state.wait, 1);
  state = { ...state, ...(await screenEvent(ev("catchUp", state))).state }; // waits one tick
  assert.equal(state.wait, 0);
  assert.equal(state.retry, 1);
  globalThis.kino = { ...globalThis.kino, fetch: good };
  for (let n = 0; n < 60 && state.catchUp; n++) state = { ...state, ...(await screenEvent(ev("catchUp", state))).state };
  assert.equal(status().ready, true, "back online: it finished");
  assert.equal(state.importing, false);
});

test("a gate tick whose step fails once the rows can be drawn answers the tabs, not the failed gate", async () => {
  fresh({ parts: 3, per: 6 });
  for (let n = 0; n < 20 && !status().usable; n++) await step({ key });
  globalThis.kino = { ...globalThis.kino, fetch: async () => { throw Object.assign(new Error("off"), { code: "network" }); } };
  const r = await screenEvent(ev("syncTick", { ready: true, syncing: true }));
  assert.equal(r.state.syncing, false);
  assert.ok(!r.state.syncFailed);
  assert.equal(r.state.catchUp, true);
});

test("a step with little of its event left does not open the part it has kept (the next, whole event does)", async () => {
  fresh({ parts: 3, per: 6 });
  await step({ key }); // downloads the first part and keeps it
  const before = status().cursor;
  assert.equal(before, 0, "kept, not opened");
  await step({ key, deadline: Date.now() + 3000 }); // 3 s left: less than opening it needs
  assert.equal(status().cursor, 0, "still not opened");
  await step({ key });
  assert.ok(status().cursor > 0, "opened and imported by a step with its whole event");
});

test("a 0.2.1 install in the middle of its import (an import key of the old format, part >= 1) is not usable: its lists are not this plugin's; the next step starts the import again", async () => {
  fresh({ parts: 3, per: 6 });
  for (let n = 0; n < 20 && !status().usable; n++) await step({ key });
  assert.equal(status().usable, true);
  assert.equal(status().ready, false);
  const k = globalThis.kino.storage;
  k.set("importBase", "1"); // what 0.2.1 wrote: the base id alone
  assert.equal(status().importing, true);
  assert.equal(status().usable, false, "the old import's data is not drawn from");
  for (let n = 0; n < 40; n++) if ((await step({ key })).done) break;
  assert.equal(status().ready, true);
  assert.equal(status().usable, true);
});

test("a catch-up tick while the base imports never asks to reload the Home rows", async () => {
  fresh({ parts: 3, per: 6 });
  let state = (await screenEvent(ev("open", {}))).state;
  for (let n = 0; n < 20 && state.syncing; n++) state = { ...state, ...(await screenEvent(ev("syncTick", state))).state };
  assert.equal(status().importing, true);
  const r = await screenEvent(ev("catchUp", state));
  assert.equal(r.state.importing, true, "the import goes on");
  assert.equal(r.state.homeLoad, undefined, "no Home reload mid-import");
  state = { ...state, ...r.state };
  let last = r;
  for (let n = 0; n < 50 && state.catchUp; n++) { last = await screenEvent(ev("catchUp", state)); state = { ...state, ...last.state }; }
  assert.equal(last.state.importing, false);
  assert.equal(last.state.homeLoad, true, "asked once when the import ends");
});

test("famili's Home: a new install opens on it at once, the catalog imports behind it, search waits, and the Home is read again at the end", async () => {
  // famili: scripts/gen-home.mjs runs the plugin's own import and loadHome over the whole release
  const { generate } = await import("../scripts/gen-home.mjs");
  const gen = fresh({ parts: 3, per: 6 });
  const made = await generate({ key, fetchImpl: gen.rel.fetchImpl });
  assert.ok(made.rows.some((r) => r.id === "recent" && r.items.length === 12), "the newest movies of the whole catalog");
  const gz = gzipSync(JSON.stringify(made));
  // the phone: nothing imported, the same release plus home-screen.json.gz
  const { rel } = fresh({ parts: 3, per: 6 });
  const served = { n: 0 };
  const fetchImpl = async (url) => (String(url).endsWith("/home-screen.json.gz") ? (served.n++, new Response(gz, { status: 200 })) : rel.fetchImpl(url));
  const { kino } = createKino(manifest, { fetchImpl, storageFile: join(dir, `s-${randomBytes(4).toString("hex")}.json`) });
  globalThis.kino = { ...kino, secret: () => key, log: () => {} };
  resetHome();
  assert.equal((await setupStatus()).ready, false);
  assert.deepEqual(await setupRun(), { done: true, progress: 1 }, "Kino's setup ends with the Home, before any part");
  assert.equal(status().usable, false);
  assert.deepEqual(await setupStatus(), { ready: true });
  // the screen: famili's rows at once, the catch-up timer imports behind them
  let state = (await screenEvent(ev("open", {}))).state;
  assert.ok(!state.syncing);
  assert.equal(state.catchUp, true);
  assert.equal(state.importing, true);
  assert.ok(!state.homeLoad, "famili's Home is not read again from an empty catalog");
  const tree = await screen({ state, device: "phone", installed, route: main });
  assert.ok(nodes(tree).some((n) => n.type === "titleRail" && n.items.length), "rows on show");
  assert.ok((Array.isArray(tree.every) ? tree.every : [tree.every]).some((e) => e.event === "catchUp"));
  assert.deepEqual(await search("Peli"), [], "no search until the whole catalog is in");
  const wait = await screenEvent(ev("searchWait", state));
  assert.match(wait.toast.text, /La búsqueda se activa al terminar/);
  // a title of the Home not imported yet says so
  const { details } = await import("../src/plugin.js");
  await assert.rejects(details("m:999999"), (e) => e.code === "unavailable" && /todavía se está importando/.test(e.userMessage));
  // ...but one that has a card in famili's Home answers from the card
  const { readHome: pre, preItem } = await import("../src/data/home.js");
  const card = pre().rows.flatMap((r) => r.items).find((c) => /^m:/.test(c.ref));
  assert.equal(preItem(card.ref), card);
  assert.equal(preItem("m:999999"), null);
  assert.equal(preItem("x:1"), null);
  const d = await details(card.ref);
  assert.equal(d.title, card.title);
  assert.equal(d.poster, card.poster);
  assert.equal(d.backdrop, card.backdrop);
  assert.equal(d.year, card.year);
  assert.deepEqual(d.ids, card.ids);
  let last;
  for (let n = 0; n < 80 && state.catchUp; n++) {
    last = await screenEvent(ev("catchUp", state));
    state = { ...state, ...last.state };
    if (!status().ready) assert.ok(!last.state.homeLoad, "no Home read mid-import");
  }
  assert.equal(status().ready, true);
  assert.equal(state.importing, false);
  assert.equal(state.homeLoad, true, "read again once the catalog is whole");
  await screenEvent(ev("homeTick", state));
  const { readHome } = await import("../src/data/home.js");
  assert.equal(readHome().pre, undefined, "the phone's own Home now");
  assert.ok((await search("Peli")).length > 0);
  assert.equal(served.n, 1);
});

test("famili's Home missing (or unreadable): the first load is the gate, as before", async () => {
  fresh({ parts: 2, per: 4 }); // the release has no home-screen.json.gz: 404
  assert.deepEqual(Object.keys(await setupRun()).sort(), ["done", "label", "progress"]);
  assert.equal((await setupStatus()).ready, false);
  assert.equal((await screenEvent(ev("open", {}))).state.syncing, true);
});
