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
import { resetHome, readHome, loadHome, homeStale, limits } from "../src/data/home.js";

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
  at: 1000, seenAt: 5, hidden: 0, cat: "[1,2]", cur: "a", genre: { m1: 15 }, lang: { m1: "LE" }, fresh: [...movies(60, 63), ...series(64, 65)],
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
        // the SDK knows the immersive root and the focus slots: they survive validation
        const have = c.caps || [];
        assert.equal(r.tree.immersive === true, have.includes("immersive") && !!tree.immersive, k + ": immersive");
        if (have.includes("immersive")) assert.equal(r.tree.immersive, true, k + ": an immersive root");
        if (device === "tv" && have.includes("focusDetails") && JSON.stringify(tree).includes("focusData")) {
          const kept = JSON.stringify(r.tree);
          const count = (text, w) => text.split('"' + w + '"').length - 1;
          assert.ok(count(kept, "focusData") > 0 && count(kept, "focusSlot") > 0, k + ": focusData and focusSlot survive the checker");
          assert.equal(count(kept, "focusData"), count(JSON.stringify(tree), "focusData"), k + ": every focusData survives");
          assert.equal(count(kept, "focusSlot"), count(JSON.stringify(tree), "focusSlot"), k + ": every focusSlot survives");
        }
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
  assert.deepEqual(tiles.map((t) => t.title), ["Inicio", "Películas", "Series", "Anime", "Doramas", "Documentales", "Animados", "Donghua", "Explorar", "Seguir viendo", "Recargar", "Agregar a la pantalla de inicio", "Ajustes"]);
  assert.deepEqual(tiles.map((t) => t.onTap), [...SECTIONS.map((s) => "nav." + s.id), "refreshCatalog", { go: { addShortcut: true } }, "openSettings"]);
  for (const t of tiles.slice(0, -3)) assert.ok(navSection(t.onTap), t.onTap);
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
  ? { i: String(i), k: "s", tm: 900000 + Number(i), t: `Serie ${i}`, y: 2000 + (i % 25), g: gc(GENRES[i % GENRES.length]), p: [0, `${i}.jpg`], b: [1, `${i}.jpg`], e: [[1, 1, [[0, `s${i}`, "L8"]]]] }
  : { i: String(i), k: "m", tm: 900000 + Number(i), t: `Peli ${i}`, y: 2000 + (i % 25), g: gc(GENRES[i % GENRES.length]), ...(i % 5 === 0 ? { ok: 1 } : {}), p: [0, `${i}.jpg`], b: [1, `${i}.jpg`], s: [[0, `m${i}`, "L8"]] });

async function setup(n, curated) {
  const rel = release();
  const titles = Array.isArray(n) ? n : Array.from({ length: n }, (_, k) => title(k + 1));
  const part = rel.put("base-1-part-00.json.gz.enc", { v: 1, type: "base", base: 1, part: 0, parts: 1, seq: 5, pre: PRE, img: IMG, titles }, { titles: titles.length });
  const f = curated ? rel.put("home.json.gz.enc", { v: 1, at: 1, rows: curated }, { at: "2026-12-01T00:00:00Z" }) : null;
  rel.setIndex({ schema: 1, cipher: "aes-256-gcm", head: 5, at: "2026-12-01T00:00:00Z", base: { id: 1, seq: 5, parts: [part] }, chunks: [], oldest: 5, ...(f ? { home: f } : {}) });
  const { kino } = createKino(manifest, { fetchImpl: rel.fetchImpl, storageFile: join(dir, `s-${randomBytes(4).toString("hex")}.json`) });
  globalThis.kino = { ...kino, secret: () => key, meta: undefined };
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
    assert.ok(nodes(tree).some((n) => n.key === (section === "home" ? "carHero" : "menuPill")), name);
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

test("the TV tabs' event \"nav\" with a value acts as \"nav.<value>\"", async () => {
  const plugin = await setup(60);
  const state = (await plugin.screenEvent(ev("open", {}))).state;
  assert.deepEqual(await plugin.screenEvent(ev("nav", state, { value: "kind.m" })), await plugin.screenEvent(ev("nav.kind.m", state)));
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
  assert.equal(nodes(tv).find((n) => n.type === "tabs").value, "explore", "Explorar is the active tab of the TV nav");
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

// ---- review follow-ups: what the data layer keeps ----

const movieIds = (a, b) => range(a, b).filter((i) => i % 3 !== 0).map(String);
const seriesIds = (a, b) => range(a, b).filter((i) => i % 3 === 0).map(String);

test("the kept copy holds the sections' rows: after a restart the categories are not empty and the copy is not stale", async () => {
  await setup(300, [{ r: 1, ids: movieIds(1, 60) }]);
  const d = await loadHome();
  assert.ok(d.rows.some((r) => /^sec\.\d\.m$/.test(r.id)), "the sections' rows are read");
  assert.ok(!d.partial);
  resetHome(); // a new runtime: only the kept copy is there
  const back = readHome();
  assert.ok(back.rows.some((r) => /^sec\.\d\.m$/.test(r.id)), "kept with the rest");
  assert.equal(homeStale(), false);
  const anime = sectionData(back, "cat.1");
  assert.ok(anime.rows.length > 0, "Anime has rows after a restart");
});

test("a copy that had to be trimmed says so: after a restart the data is stale, its genres and languages are cut to the cards it keeps", async () => {
  await setup(300, [{ r: 1, ids: movieIds(1, 60) }]);
  const full = await loadHome();
  const all = Object.keys(full.genre).length;
  const was = limits.maxChars;
  try {
    limits.maxChars = JSON.stringify(full).length - 1; // the whole does not fit, without the sections it does
    await loadHome();
    resetHome();
    const kept = readHome();
    assert.equal(kept.partial, true);
    assert.ok(!kept.rows.some((r) => /^sec\./.test(r.id)));
    assert.equal(homeStale(), true, "a trimmed copy is read again");
    const ids = new Set([...kept.rows.flatMap((r) => r.items), ...kept.fresh].map((c) => c.id));
    assert.ok(Object.keys(kept.genre).every((id) => ids.has(id)), "genres of dropped cards are gone");
    assert.ok(Object.keys(kept.genre).length < all);
    limits.maxChars = 3000; // not even the first rows fit: nothing is kept (and nothing throws)
    await loadHome();
  } finally { limits.maxChars = was; }
  resetHome();
  await loadHome();
  assert.equal(homeStale(), false, "the full data in memory is not stale");
});

test("a 40k catalog's copy fits the limit with room to spare (the sections' rows included)", async () => {
  await setup(40000, [{ r: 1, ids: movieIds(1, 60) }]);
  const d = await loadHome();
  const n = JSON.stringify(d).length;
  console.log(`home data over 40000 titles: ${n} characters (limit ${limits.maxChars})`);
  assert.ok(n < limits.maxChars * 0.8, "size " + n);
  assert.ok(!d.partial);
  resetHome();
  assert.ok(readHome().rows.some((r) => /^sec\./.test(r.id)), "kept whole");
});

test("the movies and series sections have their own curated rows (Tendencias de películas / series): a Top 10 and a hero of their own", async () => {
  await setup(200, [{ r: 1, ids: [...movieIds(1, 30), ...seriesIds(1, 30)] }, { r: 2, ids: movieIds(31, 90) }, { r: 3, ids: seriesIds(31, 120) }]);
  const d = await loadHome();
  assert.ok(d.rows.some((r) => r.id === "home.2") && d.rows.some((r) => r.id === "home.3"));
  const top = (key) => nodes(sectionView(ctx("phone", ON), sectionData(d, key), key)).find((n) => n.key === "top10");
  const movies = top("kind.m"), series = top("kind.s");
  assert.ok(movies && series, "a Top 10 each");
  assert.ok(nodes(movies).filter((n) => n.key && n.key.startsWith("top-")).every((n) => Number(n.key.slice(5)) >= 31), "movies: from home.2");
  assert.ok(nodes(series).filter((n) => n.key && n.key.startsWith("top-")).every((n) => /^top-s/.test(n.key)));
  const slides = (key) => nodes(sectionView(ctx("phone", ON), sectionData(d, key), key)).filter((n) => n.key && n.key.startsWith("slide-"));
  assert.ok(slides("kind.m").length > 0 && slides("kind.m").every((n) => n.key.startsWith("slide-m")), "the movies hero is movies");
  const home = nodes(sectionView(ctx("phone", ON), d, "home")).filter((n) => n.key === "rail-home_2" || n.key === "rail-home_3");
  assert.equal(home.length, 0, "the home itself does not draw them as rows");
});

test("a change of the app's language reads the data again (the episode badges are written in it)", async () => {
  await setup(60, [{ r: 4, ids: seriesIds(1, 60) }]);
  await loadHome();
  assert.equal(homeStale(), false);
  globalThis.kino = { ...globalThis.kino, lang: "en" };
  assert.equal(homeStale(), true, "es -> en");
  const en = await loadHome();
  assert.equal(en.ln, "en");
  assert.equal(homeStale(), false);
});

// ---- review follow-ups: the shell, the menu, the nav names and the categories ----

test("the degraded phone's arrow does what the system Back does: to the first section from any other, leaves from the first", () => {
  const home = sectionTree(ctx("phone", null), full(), "home");
  assert.deepEqual(home.appBar.leading.onPressed, { go: { close: true } });
  for (const k of ["kind.m", "cat.1", "seen"]) assert.equal(sectionTree(ctx("phone", null), full(), k).appBar.leading.onPressed, "nav.home", k);
  assert.equal(menuView(ctx("phone", null, { from: "kind.s" })).appBar.leading.onPressed, "nav.kind.s", "the menu: where it was opened");
});

test("Back never loops between the menu and Explorar: the section under Explorar is kept, whichever way Explorar was reached", async () => {
  const plugin = await setup(60);
  const explore = { name: "explore", params: {} };
  const apply = async (state, name, route) => { const r = await plugin.screenEvent(ev(name, state, route ? { route } : {})); return { state: { ...state, ...r.state }, r }; };
  let { state } = await apply((await plugin.screenEvent(ev("open", {}))).state, "nav.kind.s");
  // series -> Explorar -> menu: Back of the menu is the series section, Explorar is gone
  let step = await apply(state, "nav.explore");
  assert.deepEqual(step.r.route, { push: "explore" });
  assert.equal(step.state.section, "kind.s", "the section under Explorar stays");
  step = await apply(step.state, "nav.menu", explore);
  assert.deepEqual(step.r.route, { pop: true });
  assert.equal(step.state.section, "menu");
  assert.equal(step.state.from, "kind.s");
  assert.equal(menuView(ctx("phone", ON, step.state)).onBack, "nav.kind.s");
  const back = await apply(step.state, "nav.kind.s");
  assert.equal(back.state.section, "kind.s");
  assert.ok(!back.r.route, "no Explorar on top");
  // menu -> Explorar (its tile) -> the system Back pops the route: the screen under it is the section the menu came from, not the menu
  let m = await apply(back.state, "nav.menu");
  assert.equal(m.state.from, "kind.s");
  let e = await apply(m.state, "nav.explore");
  assert.deepEqual(e.r.route, { push: "explore" });
  assert.equal(e.state.section, "kind.s", "popping Explorar lands on the section, not on the menu");
  assert.ok(e.state.section !== "menu");
  // and the menu opened again from there still comes back to the section
  const again = await apply(e.state, "nav.menu", explore);
  assert.equal(again.state.from, "kind.s");
  assert.equal(menuView(ctx("phone", ON, { section: "menu", from: "kind.s" })).onBack, "nav.kind.s");
});

test("nav names: only the five categories; a section the state names wrongly is the first section, never an endless load", async () => {
  for (const n of ["nav.cat.0", "nav.cat.6", "nav.cat.9", "nav.cat.10", "nav.cat.15"]) assert.equal(navSection(n), null, n);
  for (const n of ["nav.cat.1", "nav.cat.5"]) assert.equal(navSection(n), n.slice(4));
  const plugin = await setup(60, [{ r: 1, ids: movieIds(1, 30) }]);
  let state = (await plugin.screenEvent(ev("open", {}))).state;
  state = { ...state, ...(await plugin.screenEvent(ev("homeTick", state))).state, homeLoad: false };
  for (const section of ["cat.9", "kind.x", "explore", 7, "nope"]) {
    const t = await draw(plugin, { ...state, section });
    assert.ok(nodes(t).some((n) => n.key === "carHero"), String(section));
    assert.ok(!nodes(t).some((n) => n.key === "carWaitPoster"), "not a loading screen: " + section);
    assert.ok(!t.every || ![].concat(t.every).some((e) => /^homeTick/.test(e.event)), "no load timer: " + section);
  }
  const t = sectionTree(ctx("phone", ON), full(), "cat.9");
  assert.equal(t.onBack, undefined, "the first section's");
});

test("a category section: its history first, its movies and series, Donghua inside Anime, then at most 6 genre rows (the most populated first)", async () => {
  const anime = (i, g, k = "s") => ({ i: String(i), k, tm: 900000 + i, t: `Anime ${i}`, y: 2020, g: gc("Anime, " + g), p: [0, `${i}.jpg`], b: [1, `${i}.jpg`], ...(k === "s" ? { e: [[1, 1, [[0, `s${i}`, "L8"]]]] } : { s: [[0, `m${i}`, "L8"]] }) });
  const GEN = ["Acción", "Aventura", "Comedia", "Drama", "Fantasía", "Terror", "Misterio", "Romance"];
  const titles = GEN.flatMap((g, n) => range(1, 3 + (GEN.length - n)).map((j) => anime(100 * (n + 1) + j, g, j % 2 ? "s" : "m")));
  const plugin = await setup(titles);
  await plugin.resolve("s:101").catch(() => {});
  globalThis.kino.storage.set("seen1", JSON.stringify([{ id: "101", kind: "s", s: 1, e: 1, at: Date.now() }]));
  const d = await (async () => { resetHome(); return loadHome(); })();
  assert.equal(d.rows.filter((r) => /^sec[.]1[.]genre[.]/.test(r.id)).length, 6, "six genre rows, not eight");
  const sec = sectionData(d, "cat.1");
  assert.equal(sec.rows[0].id, "seen", "its history first");
  assert.deepEqual(sec.rows.map((r) => r.id).slice(1, 3), ["cat-m", "cat-s"]);
  const genres = sec.rows.filter((r) => r.id.startsWith("genre."));
  assert.equal(genres.length, 6);
  const sizes = genres.map((r) => d.rows.find((x) => x.id === "sec.1." + r.id).items.length);
  assert.deepEqual(sizes, [...sizes].sort((a, b) => b - a), "the most populated first");
  assert.ok(genres.every((r) => /^browse:g:c1:[0-9]+$/.test(r.ref)));
  const tree = sectionView(ctx("phone", ON), d, "cat.1");
  assert.deepEqual(check(tree).dropped, []);
  assert.ok(nodes(tree).filter((n) => n.type === "titleRail").length >= 9);
});

test("a play (history) or a hidden title changes what the sections read: the screen asks for the data again on its own, once", async () => {
  const plugin = await setup(60, [{ r: 1, ids: movieIds(1, 30) }]);
  let state = (await plugin.screenEvent(ev("open", {}))).state;
  state = { ...state, ...(await plugin.screenEvent(ev("homeTick", state))).state };
  const timers = (t) => [].concat(t.every || []).filter((e) => /^homeTick/.test(e.event));
  assert.equal(timers(await draw(plugin, state)).length, 0, "nothing changed: no timer");
  globalThis.kino.storage.set("seen1", JSON.stringify([{ id: "1", kind: "m", at: Date.now() + 5 }])); // a play (resolve writes it)
  const t = await draw(plugin, state);
  assert.equal(timers(t).length, 1, "the history moved: the data is read again");
  state = { ...state, ...(await plugin.screenEvent(ev("homeTick", state))).state };
  assert.equal(timers(await draw(plugin, state)).length, 0);
  assert.ok(nodes(await draw(plugin, state)).find((n) => n.key === "rail-seen").items.some((i) => i.id === "m1"), "and Seguir viendo shows it");
  globalThis.kino.storage.set("noCopy", JSON.stringify([["2", Date.now()]]));
  assert.equal(timers(await draw(plugin, state)).length, 1, "a hidden title too");
});
