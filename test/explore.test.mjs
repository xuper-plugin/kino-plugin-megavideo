// The Explorar screen: filters over the facet lists and the title records, a titleGrid with paging, a count.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import { createKino } from "../sdk/kino-shim.mjs";
import { checkScreenTree } from "../sdk/screen.mjs";
import { step } from "../src/catalog/sync.js";
import { key, release, gc } from "./helpers.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(readFileSync(join(root, "kino-plugin.json"), "utf8"));
const RESOLVER = "xuper-plugin/kino-plugin-kino-resolver";
const installed = { [RESOLVER]: true };
const main = { name: "main", params: {} };
const explore = { name: "explore", params: {} };
const PRE = [["https://voe.test/e/", "voe.test", null]];
const IMG = ["https://img.test/p/"];
const Y = new Date().getFullYear();

const mv = (i, g, o = {}) => ({ i: String(i), k: "m", t: `Peli ${i}`, y: o.y, g: gc(g), ...(o.ok ? { ok: 1 } : {}), ...(o.l ? { l: o.l } : {}), p: [0, `${i}.jpg`], s: [[0, `m${i}`, "L8"]] });
const sr = (i, g, o = {}) => ({ i: String(i), k: "s", t: `Serie ${i}`, y: o.y, g: gc(g), ...(o.ok ? { ok: 1 } : {}), ...(o.l ? { l: o.l } : {}), p: [0, `${i}.jpg`], e: [[1, 1, [[0, `s${i}`, "L8"]]]] });
const TITLES = [
  ...Array.from({ length: 70 }, (_, n) => mv(n + 1, "Drama", { y: 1995 })),
  mv(71, "Drama, Comedia", { y: Y, l: "L", ok: 1 }), mv(72, "Comedia", { y: Y - 1, l: "SL" }), mv(73, "Anime, Acción", { y: 2012, l: "S" }),
  sr(80, "Drama", { y: Y, l: "L", ok: 1 }), sr(81, "Dorama, Romance", { y: 2015, l: "S" }), sr(82, "Drama", { y: 2003, l: "E" }),
];

let dir, seq = 0;
test.before(() => { dir = mkdtempSync(join(tmpdir(), "mv-explore-")); });
test.after(() => { delete globalThis.kino; rmSync(dir, { recursive: true, force: true }); });

async function setup(titles = TITLES) {
  const rel = release();
  const part = rel.put("base-1-part-00.json.gz.enc", { v: 1, type: "base", base: 1, part: 0, parts: 1, seq: 5, pre: PRE, img: IMG, titles }, { titles: titles.length });
  rel.setIndex({ schema: 1, cipher: "aes-256-gcm", head: 5, at: "2026-12-01T00:00:00Z", base: { id: 1, seq: 5, parts: [part] }, chunks: [], oldest: 5 });
  const { kino } = createKino(manifest, { fetchImpl: rel.fetchImpl, storageFile: join(dir, `s-${randomBytes(4).toString("hex")}.json`) });
  globalThis.kino = { ...kino, secret: () => key };
  for (let n = 0; n < 500; n++) if ((await step({ key })).done) break;
  const plugin = await import(`../src/plugin.js?x=${++seq}`);
  return { plugin, kino: globalThis.kino };
}
const nodes = (t, out = []) => {
  if (Array.isArray(t)) { for (const x of t) nodes(x, out); return out; }
  if (!t || typeof t !== "object") return out;
  if (typeof t.type === "string") out.push(t);
  for (const v of Object.values(t)) if (v && typeof v === "object") nodes(v, out);
  return out;
};
const ev = (name, state, extra = {}) => ({ name, state, route: explore, device: "phone", ...extra });
/** Opens Explorar from the main screen and returns the state. */
async function open(plugin) {
  const r = await plugin.screenEvent({ name: "nav.explore", state: { ready: true }, route: main, device: "phone" });
  assert.deepEqual(r.route, { push: "explore" });
  const first = { ready: true, ...r.state };
  assert.ok(!grid(await draw(plugin, first)), "the page opens at once, loading");
  return { ...first, ...(await plugin.screenEvent(ev("exLoad", first))).state };
}
const draw = (plugin, state) => plugin.screen({ state, device: "phone", installed, route: explore });
const grid = (tree) => nodes(tree).find((n) => n.type === "titleGrid");
const refs = (tree) => (grid(tree) ? grid(tree).items.map((i) => i.ref) : []);
const count = (tree) => (nodes(tree).find((n) => n.key === "exCount") || {}).text;
/** Sends a filter event and returns the new state and the tree. */
async function pick(plugin, state, name, value) {
  const r = await plugin.screenEvent(ev(name, state, { value }));
  state = { ...state, ...r.state };
  return { state, tree: await draw(plugin, state) };
}

test("Explorar is a destination of the Cine menu (phone) and of the TV's top nav; its event pushes the route", async () => {
  const { plugin } = await setup();
  let state = (await plugin.screenEvent({ name: "open", state: {}, route: main, device: "phone" })).state;
  for (let n = 0; n < 5 && state.pending && state.pending.length; n++) state = { ...state, ...(await plugin.screenEvent({ name: "tick", state, route: main, device: "phone" })).state };
  const menu = await plugin.screen({ state: { ...state, section: "menu" }, device: "phone", installed, route: main });
  const b = nodes(menu).find((n) => n.key === "menu-explore");
  assert.ok(b, "a menu entry");
  assert.equal(b.onTap, "nav.explore");
  const tv = await plugin.screen({ state: { ...state, section: "kind.m" }, device: "tv", installed, route: main });
  assert.ok(nodes(tv).some((n) => n.type === "tabs" && n.onChange === "nav" && n.tabs.some((t) => t.value === "explore")), "a TV tab");
  const r = await plugin.screenEvent({ name: "nav.explore", state, route: main, device: "phone" });
  assert.deepEqual(r.route, { push: "explore" });
});

test("no filters: every title, the verified first then the newest, 60 a page, 'Más' by scrolling, a count", async () => {
  const { plugin } = await setup();
  const state = await open(plugin);
  const tree = await draw(plugin, state);
  assert.equal(count(tree), "76 títulos");
  assert.deepEqual(refs(tree).slice(0, 6), ["s:80", "m:71", "s:82", "s:81", "m:73", "m:72"]);
  assert.equal(refs(tree).length, 60);
  assert.equal(grid(tree).onEndReached.event, "exMore");
  assert.ok(!grid(tree).done);
  const more = await pick(plugin, state, "exMore");
  assert.equal(refs(more.tree).length, 76);
  assert.equal(grid(more.tree).done, true);
  assert.equal(count(more.tree), "76 títulos");
});

test("Tipo, Categoría, Género", async () => {
  const { plugin } = await setup();
  let s = await open(plugin);
  let r = await pick(plugin, s, "exKind", "s");
  assert.deepEqual(refs(r.tree), ["s:80", "s:82", "s:81"]);
  assert.equal(count(r.tree), "3 títulos");
  r = await pick(plugin, r.state, "exKind", "all");
  r = await pick(plugin, r.state, "exCat", "2");
  assert.deepEqual(refs(r.tree), ["s:81"]);
  assert.equal(count(r.tree), "1 título");
  r = await pick(plugin, r.state, "exCat", "1");
  assert.deepEqual(refs(r.tree), ["m:73"]);
  r = await pick(plugin, r.state, "exCat", "all");
  r = await pick(plugin, r.state, "exGenre", "13");
  assert.deepEqual(refs(r.tree), ["m:71", "m:72"]);
});

test("Año (a recent year, a decade, older), Idioma, Solo verificados, and filters together", async () => {
  const { plugin } = await setup();
  let r = { state: await open(plugin) };
  r = await pick(plugin, r.state, "exYear", String(Y));
  assert.deepEqual(refs(r.tree), ["s:80", "m:71"]);
  r = await pick(plugin, r.state, "exYear", String(Y - 1));
  assert.deepEqual(refs(r.tree), ["m:72"]);
  r = await pick(plugin, r.state, "exYear", "2010s");
  assert.deepEqual(refs(r.tree), ["s:81", "m:73"]);
  r = await pick(plugin, r.state, "exYear", "1990s");
  assert.equal(count(r.tree), "70 títulos");
  assert.equal(refs(r.tree).length, 60);
  r = await pick(plugin, r.state, "exYear", "all");
  r = await pick(plugin, r.state, "exLang", "S");
  assert.deepEqual(refs(r.tree), ["s:81", "m:73", "m:72"]);
  r = await pick(plugin, r.state, "exLang", "all");
  r = await pick(plugin, r.state, "exOk", true);
  assert.deepEqual(refs(r.tree), ["s:80", "m:71"]);
  r = await pick(plugin, r.state, "exOk", false);
  r = await pick(plugin, r.state, "exKind", "m");
  r = await pick(plugin, r.state, "exLang", "L");
  assert.deepEqual(refs(r.tree), ["m:71", "m:72"]);
  r = await pick(plugin, r.state, "exYear", String(Y));
  assert.deepEqual(refs(r.tree), ["m:71"]);
});

test("Orden: más nuevos, año, A-Z; and Limpiar filtros", async () => {
  const { plugin } = await setup();
  let r = { state: await open(plugin) };
  r = await pick(plugin, r.state, "exLang", "S");
  r = await pick(plugin, r.state, "exOrder", "year");
  assert.deepEqual(refs(r.tree), ["m:72", "s:81", "m:73"]);
  r = await pick(plugin, r.state, "exOrder", "az");
  assert.deepEqual(refs(r.tree), ["m:72", "m:73", "s:81"]);
  r = await pick(plugin, r.state, "exOrder", "new");
  assert.deepEqual(refs(r.tree), ["s:81", "m:73", "m:72"]);
  r = await pick(plugin, r.state, "exKind", "s");
  const cleared = await pick(plugin, r.state, "exClear");
  assert.equal(count(cleared.tree), "76 títulos");
  assert.equal(refs(cleared.tree).length, 60);
});

test("a title whose copies all failed on this phone is not listed", async () => {
  const { plugin, kino } = await setup();
  kino.storage.set("noCopy", JSON.stringify([["71", Date.now()]]));
  const tree = await draw(plugin, await open(plugin));
  assert.ok(!refs(tree).includes("m:71"));
  assert.equal(count(tree), "75 títulos");
});

test("the tree passes the screen checker, its events have valid names, and every filter is there", async () => {
  const { plugin } = await setup();
  const tree = await draw(plugin, await open(plugin));
  const checked = checkScreenTree(tree);
  assert.deepEqual(checked.dropped, []);
  const names = [];
  const walk = (o) => { if (Array.isArray(o)) o.forEach(walk); else if (o && typeof o === "object") { for (const [k, v] of Object.entries(o)) { if ((k === "onChanged" || k === "onPressed") && typeof v === "string") names.push(v); else if (k === "event" && typeof v === "string") names.push(v); walk(v); } } };
  walk(tree);
  assert.ok(names.length >= 8);
  for (const n of names) assert.match(n, /^[A-Za-z0-9._~-]{1,128}$/);
  const keys = nodes(tree).map((n) => n.key);
  for (const k of ["exKind", "exCat", "exGenre", "exYear", "exLang", "exOk", "exOrder", "exClear", "exCount", "exGrid"]) assert.ok(keys.includes(k), k);
  const opts = (k) => nodes(tree).find((n) => n.key === k).options.map((o) => o.value);
  assert.deepEqual(opts("exKind"), ["all", "m", "s"]);
  assert.deepEqual(opts("exCat"), ["all", "1", "2", "3", "4", "5"]);
  assert.deepEqual(opts("exGenre").slice(0, 3), ["all", "15", "13"]);
  assert.deepEqual(opts("exYear"), ["all", ...Array.from({ length: 8 }, (_, i) => String(Y - i)), "2020s", "2010s", "2000s", "1990s", "older"]);
  assert.deepEqual(opts("exLang"), ["all", "L", "E", "S"]);
  assert.deepEqual(opts("exOrder"), ["new", "year", "az"]);
});

test("a runtime that lost the results shows a loading state with a timer that loads them", async () => {
  const a = await setup();
  const state = await open(a.plugin);
  const b = await import(`../src/plugin.js?x=${++seq}`); // another runtime: no results in memory
  const loading = await b.screen({ state, device: "phone", installed, route: explore });
  assert.ok(!grid(loading));
  assert.deepEqual(checkScreenTree(loading).every, [{ ms: 1000, event: "exLoad" }]);
  const r = await b.screenEvent(ev("exLoad", state));
  const tree = await b.screen({ state: { ...state, ...r.state }, device: "phone", installed, route: explore });
  assert.equal(refs(tree).length, 60);
  assert.ok(!checkScreenTree(tree).every.length);
});

test("the order changes without reading again; a change of the catalog or of the hidden titles reads again", async () => {
  const { plugin, kino } = await setup();
  const state = await open(plugin);
  let reads = 0;
  const real = kino.catalog.get;
  globalThis.kino = { ...kino, catalog: { ...kino.catalog, get: (...a) => { reads++; return real(...a); } } };
  const r = await pick(plugin, { ...state, ex: { ...state.ex, k: "all" } }, "exOrder", "az");
  assert.equal(reads, 0, "the order is applied to the kept results");
  assert.equal(refs(r.tree).length, 60);
  kino.storage.set("noCopy", JSON.stringify([["71", Date.now()]]));
  const again = await draw(plugin, r.state);
  assert.ok(!grid(again), "a hidden title: the kept results are stale, loading again");
});

test("paging reaches every result and the count is what can be paged to", async () => {
  const { plugin } = await setup();
  let state = await open(plugin);
  for (let n = 0; n < 3; n++) state = { ...state, ...(await plugin.screenEvent(ev("exMore", state))).state };
  const tree = await draw(plugin, state);
  assert.equal(refs(tree).length, 76);
  assert.equal(count(tree), "76 títulos");
});

// ---- Kino draws and keeps at most 500 items in a grid (MAX_LIST_ITEMS): Explorar never builds more ----

import { EX_MAX, exOf, DEFAULT as EX_DEFAULT } from "../src/explore.js";

test("the page size is capped at what Kino draws: 500", () => {
  assert.equal(EX_MAX, 500);
  assert.equal(exOf({ n: 3000 }).n, 500);
  assert.equal(exOf({ n: 560 }).n, 500);
  assert.equal(exOf({ n: 120 }).n, 120);
  assert.equal(exOf({}).n, EX_DEFAULT.n);
});

test("700 results: the grid stops at 500 with 'más de 500', and exMore stops growing there", async () => {
  const many = Array.from({ length: 700 }, (_, n) => mv(n + 1, "Drama", { y: 1995 }));
  const { plugin } = await setup(many);
  let state = await open(plugin);
  for (let n = 0; n < 12; n++) state = { ...state, ...(await plugin.screenEvent(ev("exMore", state))).state };
  const tree = await draw(plugin, state);
  assert.equal(refs(tree).length, 500);
  assert.equal(grid(tree).done, true, "no more to ask for");
  assert.equal(count(tree), "más de 500 títulos");
  assert.deepEqual(checkScreenTree(tree, "es", undefined, { apiVersion: 35 }).dropped, [], "the SDK drops nothing");
  assert.ok(exOf(state.ex).n <= 500);
});

test("exactly 500 results are 500, not 'more'", async () => {
  const { plugin } = await setup(Array.from({ length: 500 }, (_, n) => mv(n + 1, "Drama", { y: 1995 })));
  let state = await open(plugin);
  for (let n = 0; n < 12; n++) state = { ...state, ...(await plugin.screenEvent(ev("exMore", state))).state };
  const tree = await draw(plugin, state);
  assert.equal(refs(tree).length, 500);
  assert.equal(count(tree), "500 títulos");
  assert.equal(grid(tree).done, true);
});

test("while the catalog imports, Explorar and Settings keep the catch-up timer (the import must not pause there), and Explorar shows the import line", async () => {
  const { plugin } = await setup();
  const state = { ...(await open(plugin)), catchUp: true, importing: true, importPct: 40 };
  const on = (t) => [].concat(t.every || []).filter((e) => e.event === "catchUp");
  const ex = await plugin.screen({ device: "phone", caps: ["immersive"], insets: { top: 0, bottom: 0, left: 0, right: 0 }, state, installed, route: explore });
  assert.equal(on(ex).length, 1, "Explorar");
  assert.equal(on(ex)[0].ms, 1000);
  assert.ok(nodes(ex).some((n) => n.key === "importingText" && /40 %/.test(n.text)), "the import banner");
  const settings = await plugin.screen({ device: "phone", state, installed, route: { name: "settings", params: {} } });
  assert.equal(on(settings).length, 1, "Settings");
  const quiet = await plugin.screen({ device: "phone", caps: ["immersive"], state: { ...state, catchUp: false, importing: false }, installed, route: explore });
  assert.equal(on(quiet).length, 0, "no import, no timer");
});
