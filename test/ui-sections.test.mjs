// P4: the menu, the kind and category sections, Seguir viendo and Explorar inside the shell, the nav events, and the per-section
// tree cache; the trees are checked phone / tv x caps, and the nav handler is timed over a 40k-title catalog.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import { performance } from "node:perf_hooks";
import { createKino } from "../sdk/kino-shim.mjs";
import { checkScreenTree, countNodes } from "../sdk/screen.mjs";
import { step } from "../src/catalog/sync.js";
import { key, release, gc } from "./helpers.mjs";
import { SECTIONS, navSection } from "../src/ui/shell.js";
import { menuView } from "../src/ui/menu.js";
import { sectionData, sectionView, seenView, sectionTree, dataVersion, clearTreeCache } from "../src/ui/section.js";
import { resetHome } from "../src/data/home.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(readFileSync(join(root, "kino-plugin.json"), "utf8"));
const RESOLVER = "xuper-plugin/kino-plugin-kino-resolver";
const installed = { [RESOLVER]: true };
const main = { name: "main", params: {} };
const PRE = [["https://voe.test/e/", "voe.test", null]];
const IMG = ["https://img.test/p/", "https://img.test/b/"];
const ZERO = { top: 0, bottom: 0, left: 0, right: 0 };
const INSETS = { top: 37, bottom: 24, left: 8, right: 12 };
const ON = ["immersive", "focusDetails"];
const ctx = (device, caps, state = {}) => ({ device, state, ...(caps ? { caps, insets: device === "tv" ? ZERO : INSETS } : {}) });
const check = (tree) => checkScreenTree(tree, "es", undefined, { apiVersion: 35 });
const EVENT = /^[A-Za-z0-9._~-]{1,128}$/;

const nodes = (t, out = []) => {
  if (Array.isArray(t)) { for (const x of t) nodes(x, out); return out; }
  if (!t || typeof t !== "object") return out;
  if (typeof t.type === "string") out.push(t);
  for (const v of Object.values(t)) if (v && typeof v === "object") nodes(v, out);
  return out;
};
const depth = (n, d = 1) => Math.max(d, ...Object.values(n).flatMap((v) => (Array.isArray(v) ? v : [v])).filter((v) => v && typeof v === "object").map((v) => (typeof v.type === "string" ? depth(v, d + 1) : depth(v, d))));
/** Every event name a tree names (a string action, or an `{ event }`), to check they are valid. */
const eventsOf = (tree) => {
  const out = [];
  const walk = (v, k) => {
    if (typeof v === "string" && (k === "onPressed" || k === "onTap" || k === "onBack" || k === "onChanged" || k === "event")) out.push(v);
    else if (v && typeof v === "object") for (const [kk, x] of Object.entries(v)) walk(x, kk);
  };
  walk(tree, "");
  return out;
};

const card = (i, o = {}) => ({ id: (o.kind === "series" ? "s" : "m") + i, ref: (o.kind === "series" ? "s:" : "m:") + i, title: `Titulo ${i}`, kind: o.kind || "movie", year: 2020,
  poster: `https://img.test/p/${i}.jpg`, ...(o.nob ? {} : { backdrop: `https://img.test/b/${i}.jpg` }), ...(o.badge ? { badges: [o.badge] } : {}) });
const range = (a, b) => Array.from({ length: b - a + 1 }, (_, n) => a + n);
const row = (id, title, items, ref) => ({ id, title, titleEn: title, ...(ref ? { ref } : {}), items });
const movies = (a, b) => range(a, b).map((i) => card(i));
const series = (a, b) => range(a, b).map((i) => card(i, { kind: "series" }));
const full = (o = {}) => ({
  at: 1000, seenAt: 5, hidden: 0, cat: "[1,2]", cur: "a", genre: { m1: 15 }, lang: { m1: "LE" }, resume: { s30: [1, 2] }, fresh: [...movies(60, 63), ...series(64, 65)],
  rows: [
    row("seen", "Seguir viendo", [card(30, { kind: "series", badge: "T1 · E2" }), card(31)]),
    row("sec.seen", "Seguir viendo", [card(30, { kind: "series", badge: "T1 · E2" }), card(31), ...movies(32, 40)]),
    row("home.1", "Tendencias", [...movies(1, 6), ...series(40, 45)]),
    row("home.4", "Nuevos capítulos este mes", series(40, 47), "browse:h:a:4"),
    row("home.5", "Estrenos", movies(50, 57), "browse:h:a:5"),
    row("recent", "Películas recién agregadas", movies(70, 77), "browse:recent"),
    row("recentTv", "Series recién agregadas", series(90, 97), "browse:recentTv"),
    row("cat.1", "Anime", [...movies(80, 85), ...series(86, 89)], "browse:g:a:1"),
    row("cat.5", "Donghua", [...movies(100, 103), ...series(104, 106)], "browse:g:a:5"),
    row("sec.1.m", "Anime: películas", movies(80, 91), "browse:g:m:1"),
    row("sec.1.s", "Anime: series", series(120, 131), "browse:g:s:1"),
    row("sec.5.m", "Donghua: películas", movies(100, 105), "browse:g:m:5"),
    row("sec.2.s", "Doramas: series", series(140, 151), "browse:g:s:2"),
  ],
  ...o,
});

const KEYS = ["home", "kind.m", "kind.s", "cat.1", "cat.2", "cat.3", "cat.4", "cat.5", "seen"];

// ---- the data of each section ----

test("a kind section keeps the titles of its kind; a category has its own movies and series rows, Donghua inside Anime", () => {
  const m = sectionData(full(), "kind.m");
  assert.ok(m.rows.every((r) => r.items.every((c) => c.kind === "movie")));
  assert.ok(!m.rows.some((r) => /^sec\./.test(r.id) || r.id === "recentTv"));
  assert.ok(m.rows.some((r) => r.id === "recent") && m.rows.some((r) => r.id === "home.5"));
  assert.ok(m.fresh.every((c) => c.kind === "movie"));
  const s = sectionData(full(), "kind.s");
  assert.ok(s.rows.every((r) => r.items.every((c) => c.kind === "series")) && s.rows.some((r) => r.id === "home.4"));
  const anime = sectionData(full(), "cat.1");
  assert.deepEqual(anime.rows.map((r) => r.id), ["cat-m", "cat-s", "cat-donghua"]);
  assert.equal(anime.noMoods, true);
  assert.deepEqual(sectionData(full(), "cat.5").rows.map((r) => r.id), ["cat-m"], "Donghua is its own section");
  assert.deepEqual(sectionData(full(), "cat.3").rows, [], "a category with no titles has no rows");
  assert.equal(sectionData(null, "kind.m"), null);
  assert.equal(sectionData(full(), "nope"), null);
});

test("a category section's hero is its newest titles with a backdrop; its rows are Kino rails of its movies and series", () => {
  const tree = sectionView(ctx("phone", ON), full(), "cat.1");
  const all = nodes(tree);
  assert.ok(all.some((n) => n.key && n.key.startsWith("slide-")), "a hero");
  const rails = all.filter((n) => n.type === "titleRail");
  assert.deepEqual(rails.map((r) => r.title), ["Anime: películas", "Anime: series", "Donghua"]);
  assert.ok(!all.some((n) => n.key === "moods"), "no mood tiles in a category");
  assert.ok(!all.some((n) => n.key === "top10"), "no Top 10 in a category");
});

test("a section with no titles says so (and still has the shell)", () => {
  const tree = sectionView(ctx("phone", ON), full(), "cat.3");
  assert.ok(nodes(tree).some((n) => n.key === "sectionEmpty"));
  assert.ok(nodes(tree).some((n) => n.key === "menuPill"));
  assert.deepEqual(check(tree).dropped, []);
});

test("Seguir viendo is a grid of the whole history; empty and loading have their own text", () => {
  const grid = nodes(seenView(ctx("phone", ON), full())).find((n) => n.type === "titleGrid");
  assert.equal(grid.items.length, 11);
  assert.equal(grid.items[0].badges[0], "T1 · E2");
  const none = nodes(seenView(ctx("phone", ON), full({ rows: [] })));
  assert.ok(none.some((n) => n.key === "seenEmpty") && !none.some((n) => n.type === "titleGrid"));
  assert.ok(nodes(seenView(ctx("phone", ON), null)).some((n) => n.key === "seenSkeleton"));
});

// ---- the trees ----

for (const device of ["phone", "tv"]) {
  for (const [label, caps] of [["caps on", ON], ["caps off", null], ["only focusDetails", ["focusDetails"]], ["only immersive", ["immersive"]]]) {
    test(`${device}, ${label}: every section and the menu are valid trees (0 drops, <= 600 nodes, depth headroom, <= 24 animated, event names)`, () => {
      let biggest = 0;
      for (const k of [...KEYS, "menu"]) {
        const c = ctx(device, caps);
        const tree = k === "menu" ? menuView(c) : sectionTree(c, full(), k);
        const r = check(tree);
        assert.deepEqual(r.dropped, [], k);
        const n = countNodes(r.tree);
        biggest = Math.max(biggest, n);
        assert.ok(n <= 600, `${k}: ${n} nodes`);
        assert.ok(nodes(tree).filter((x) => x.animate).length <= 24, k);
        assert.ok(depth(tree) <= 8, `${k}: depth ${depth(tree)}`);
        for (const e of eventsOf(tree)) assert.match(e, EVENT, `${k}: ${e}`);
        const keys = nodes(tree).map((x) => x.key).filter(Boolean);
        assert.equal(new Set(keys).size, keys.length, `${k}: keys are unique`);
        if (k !== "menu" && k !== "home") assert.equal(tree.onBack, "nav.home", `${k}: Back goes to the first section`);
        console.log(`sections ${device} ${label} ${k}: ${n} nodes`);
      }
      assert.ok(biggest > 0);
    });
  }
}

test("the menu lists Inicio, Películas, Series, Anime..Donghua, Explorar, Seguir viendo and Ajustes, each with its event; the one it came from is marked", () => {
  const tree = menuView(ctx("phone", ON, { section: "menu", from: "kind.s" }));
  const tiles = nodes(tree).filter((n) => n.type === "ListTile");
  assert.deepEqual(tiles.map((t) => t.title), ["Inicio", "Películas", "Series", "Anime", "Doramas", "Documentales", "Animados", "Donghua", "Explorar", "Seguir viendo", "Ajustes"]);
  assert.deepEqual(tiles.map((t) => t.onTap), [...SECTIONS.map((s) => "nav." + s.id), "openSettings"]);
  for (const t of tiles.slice(0, -1)) assert.ok(navSection(t.onTap), t.onTap);
  assert.deepEqual(tiles.filter((t) => t.trailing).map((t) => t.key), ["menu-kind.s"]);
  assert.equal(tree.onBack, "nav.kind.s", "Back goes where the menu was opened");
  assert.equal(menuView(ctx("tv", ON)).onBack, "nav.home");
});

// ---- the tree cache ----

test("a revisit with the same data returns the cached tree; another data version, device, caps or section does not", () => {
  clearTreeCache();
  const d = full();
  const a = sectionTree(ctx("phone", ON), d, "kind.m");
  assert.equal(sectionTree(ctx("phone", ON), d, "kind.m"), a, "the same object");
  assert.equal(sectionTree(ctx("phone", ON), full(), "kind.m"), a, "an equal data version too");
  assert.notEqual(sectionTree(ctx("phone", ON), d, "kind.s"), a);
  assert.notEqual(sectionTree(ctx("tv", ON), d, "kind.m"), a);
  assert.notEqual(sectionTree(ctx("phone", null), d, "kind.m"), a);
  assert.notEqual(sectionTree({ ...ctx("phone", ON), insets: { ...INSETS, top: 50 } }, d, "kind.m"), a);
});

test("a change of the catalog, the curated rows, the history or the hidden titles invalidates the cache", () => {
  clearTreeCache();
  const c = ctx("phone", ON);
  const a = sectionTree(c, full(), "kind.m");
  for (const change of [{ cat: "[2,3]" }, { cur: "b" }, { seenAt: 6 }, { hidden: 1 }, { at: 2000 }]) {
    const b = sectionTree(c, full(change), "kind.m");
    assert.notEqual(b, a, JSON.stringify(change));
    assert.notEqual(dataVersion(full(change)), dataVersion(full()));
    assert.equal(sectionTree(c, full(change), "kind.m"), b, "and the new one is cached");
  }
});

test("a tree that depends on the state is built each time: loading, the import line, a failed load", () => {
  clearTreeCache();
  const d = full();
  for (const state of [{ homeLoad: true }, { importing: true, importPct: 40 }, { homeFailed: true }]) {
    const c = ctx("phone", ON, state);
    assert.notEqual(sectionTree(c, d, "kind.m"), sectionTree(c, d, "kind.m"), JSON.stringify(state));
  }
  const wait = sectionTree(ctx("phone", ON), null, "kind.m");
  assert.deepEqual(wait.every, { ms: 1000, event: "homeTick" }, "no data: skeletons and the load timer");
  assert.ok(nodes(wait).some((n) => n.key === "heroSkeleton"));
});

// ---- through the plugin, over a big catalog ----

let dir, seq = 0;
test.before(() => { dir = mkdtempSync(join(tmpdir(), "mv-sec-")); });
test.after(() => { delete globalThis.kino; rmSync(dir, { recursive: true, force: true }); });

const GENRES = ["Drama", "Comedia", "Anime, Acción", "Dorama, Romance", "Documental, Historia", "Animados, Comedia", "Donghua, Acción", "Terror"];
const title = (i) => (i % 3 === 0
  ? { i: String(i), k: "s", t: `Serie ${i}`, y: 2000 + (i % 25), g: gc(GENRES[i % GENRES.length]), p: [0, `${i}.jpg`], b: [1, `${i}.jpg`], e: [[1, 1, [[0, `s${i}`, "L8"]]]] }
  : { i: String(i), k: "m", t: `Peli ${i}`, y: 2000 + (i % 25), g: gc(GENRES[i % GENRES.length]), ...(i % 5 === 0 ? { ok: 1 } : {}), p: [0, `${i}.jpg`], b: [1, `${i}.jpg`], s: [[0, `m${i}`, "L8"]] });

async function setup(n, curated) {
  const rel = release();
  const titles = Array.from({ length: n }, (_, k) => title(k + 1));
  const part = rel.put("base-1-part-00.json.gz.enc", { v: 1, type: "base", base: 1, part: 0, parts: 1, seq: 5, pre: PRE, img: IMG, titles }, { titles: titles.length });
  const f = curated ? rel.put("home.json.gz.enc", { v: 1, at: 1, rows: curated }, { at: "2026-12-01T00:00:00Z" }) : null;
  rel.setIndex({ schema: 1, cipher: "aes-256-gcm", head: 5, at: "2026-12-01T00:00:00Z", base: { id: 1, seq: 5, parts: [part] }, chunks: [], oldest: 5, ...(f ? { home: f } : {}) });
  const { kino } = createKino(manifest, { fetchImpl: rel.fetchImpl, storageFile: join(dir, `s-${randomBytes(4).toString("hex")}.json`) });
  globalThis.kino = { ...kino, secret: () => key };
  resetHome();
  clearTreeCache();
  for (let k = 0; k < 400; k++) if ((await step({ key })).done) break;
  return await import(`../src/plugin.js?sec=${++seq}`);
}
const ev = (name, state, extra = {}) => ({ name, state, route: main, device: "phone", ...extra });
const draw = (plugin, state, device = "phone", on = true) => plugin.screen({ ...ctx(device, on ? ON : null), state, installed, route: main });

test("the nav events through the plugin: each section loads the data, draws its rows and Back goes home", async () => {
  const plugin = await setup(60, [{ r: 1, ids: range(1, 12).map(String) }]);
  let state = (await plugin.screenEvent(ev("open", {}))).state;
  for (const [name, section] of [["nav.kind.m", "kind.m"], ["nav.kind.s", "kind.s"], ["nav.cat.1", "cat.1"], ["nav.cat.5", "cat.5"], ["nav.seen", "seen"], ["nav.home", "home"]]) {
    const r = await plugin.screenEvent(ev(name, state));
    assert.equal(r.state.section, section, name);
    state = { ...state, ...r.state };
    const wait = await draw(plugin, state);
    if (state.homeLoad) {
      assert.ok([].concat(wait.every).some((e) => e.event === "homeTick"), "the load timer");
      state = { ...state, ...(await plugin.screenEvent(ev("homeTick", state))).state };
    }
    const tree = await draw(plugin, state);
    assert.deepEqual(check(tree).dropped, [], name);
    assert.ok(nodes(tree).some((n) => n.key === "menuPill"), name);
    assert.ok(!nodes(tree).some((n) => n.key === "tabsRow" || n.type === "TabBar"), "no std tabs");
    if (section === "kind.m") assert.ok(nodes(tree).filter((n) => n.type === "titleRail").every((r) => r.items.every((i) => i.kind === "movie")));
    if (section === "seen") assert.ok(nodes(tree).some((n) => n.key === "seenEmpty"), "nothing played yet");
  }
  const menu = await plugin.screenEvent(ev("nav.menu", { ...state, section: "kind.s" }));
  assert.deepEqual([menu.state.section, menu.state.from], ["menu", "kind.s"]);
  const again = await plugin.screenEvent(ev("nav.menu", { ...state, ...menu.state }));
  assert.equal(again.state.from, "kind.s", "the menu opened twice remembers where it came from");
  const x = await plugin.screenEvent(ev("nav.explore", state));
  assert.deepEqual(x.route, { push: "explore" });
});

test("from Explorar a nav event pops the page and picks the section; Explorar itself is drawn inside the shell", async () => {
  const plugin = await setup(60);
  let state = (await plugin.screenEvent(ev("open", {}))).state;
  const explore = { name: "explore", params: {} };
  const push = await plugin.screenEvent(ev("nav.explore", state));
  state = { ...state, ...push.state };
  const tree = await plugin.screen({ ...ctx("phone", ON), state, installed, route: explore });
  assert.ok(nodes(tree).some((n) => n.key === "menuPill") && nodes(tree).some((n) => n.key === "exFilters"), "filters in the Cine shell");
  assert.deepEqual(check(tree).dropped, []);
  const tv = await plugin.screen({ ...ctx("tv", ON), state, installed, route: explore });
  assert.ok(nodes(tv).some((n) => n.key === "nav-explore" && n.selected), "Explorar is the marked entry of the TV nav");
  const degraded = await plugin.screen({ ...ctx("phone", null), state, installed, route: explore });
  assert.equal(degraded.appBar.leading.onPressed, "back", "the arrow pops the page");
  const go = await plugin.screenEvent(ev("nav.kind.s", state, { route: explore }));
  assert.equal(go.state.section, "kind.s");
  assert.deepEqual(go.route, { pop: true });
  const same = await plugin.screenEvent(ev("nav.explore", state, { route: explore }));
  assert.ok(!same.route, "already there");
});

test("40k titles: a nav.* handler answers within budget, and a revisit draws the cached tree", async () => {
  const plugin = await setup(40000, [{ r: 1, ids: range(1, 20).map(String) }]);
  let state = (await plugin.screenEvent(ev("open", {}))).state;
  state = { ...state, ...(await plugin.screenEvent(ev("homeTick", state))).state };
  const ms = [];
  for (const name of ["nav.kind.m", "nav.kind.s", "nav.cat.1", "nav.cat.2", "nav.seen", "nav.menu", "nav.home"]) {
    const t0 = performance.now();
    const r = await plugin.screenEvent(ev(name, state));
    const dt = performance.now() - t0;
    ms.push(dt);
    assert.ok(dt < 1500, `${name} took ${dt.toFixed(1)} ms`);
    state = { ...state, ...r.state, homeLoad: false };
  }
  console.log(`nav.* handler over 40000 titles: max ${Math.max(...ms).toFixed(1)} ms, each ${ms.map((x) => x.toFixed(1)).join(" / ")} ms`);
  // the section switch the person feels: the event, the load timer that reads the data, the first draw (the catch-up timer's own copy of the tree is another object)
  const t0 = performance.now();
  let st = { ...state, ...(await plugin.screenEvent(ev("nav.kind.m", { ...state, homeLoad: false }))).state, homeLoad: true, catchUp: false };
  st = { ...st, ...(await plugin.screenEvent(ev("homeTick", st))).state };
  await draw(plugin, st);
  console.log(`nav.kind.m with a data load (homeTick) and the first draw, over 40000 titles: ${(performance.now() - t0).toFixed(1)} ms`);
  state = { ...st, catchUp: false };
  const t1 = performance.now();
  const a = await draw(plugin, { ...state, section: "kind.m" });
  const cold = performance.now() - t1;
  const t2 = performance.now();
  const b = await draw(plugin, { ...state, section: "kind.m" });
  const warm = performance.now() - t2;
  assert.equal(b, a, "the same tree object on a revisit");
  console.log(`section draw over 40000 titles: first ${cold.toFixed(1)} ms, cached ${warm.toFixed(2)} ms`);
  assert.ok(nodes(a).filter((n) => n.type === "titleRail").length > 0, "rows from the catalog");
});
