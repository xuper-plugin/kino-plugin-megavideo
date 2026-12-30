// P2: the phone's Cine home: hero carousel, Top 10, moods, new episodes, the rows' order and the insets, from the pure views and
// through the plugin's events (the data is loaded by an event, the screen only draws it).
import { test } from "node:test";
import assert from "node:assert/strict";
import { checkScreenTree, countNodes } from "../sdk/screen.mjs";
import { heroSlides } from "../src/ui/hero.js";
import { top10, moodTiles, moodsNode } from "../src/ui/rows.js";
import { homeView as view, isHomeTick, homeTickEvent } from "../src/ui/home.js";

// The hero-and-rows layout is the sections' (Inicio is La cartelera: always-new-home.test.mjs), so it is drawn as one.
const homeView = (c, d, o) => view(c, d, { section: "kind.m", ...o });

const INSETS = { top: 37, bottom: 24, left: 8, right: 12 };
const ctx = (on, state = {}) => ({ device: "phone", state, ...(on ? { caps: ["immersive", "focusDetails"], insets: INSETS } : {}) });
const nodes = (t, out = []) => {
  if (Array.isArray(t)) { for (const x of t) nodes(x, out); return out; }
  if (!t || typeof t !== "object") return out;
  if (typeof t.type === "string") out.push(t);
  for (const v of Object.values(t)) if (v && typeof v === "object") nodes(v, out);
  return out;
};
const pos = (n) => (n.positioned && n.positioned.compact ? n.positioned.compact : n.positioned);
const card = (i, o = {}) => ({ id: (o.kind === "series" ? "s" : "m") + i, ref: (o.kind === "series" ? "s:" : "m:") + i, title: `Titulo ${i}`, kind: o.kind || "movie", year: 2020,
  poster: `https://img.test/p/${i}.jpg`, ...(o.nob ? {} : { backdrop: `https://img.test/b/${i}.jpg` }), ...(o.badge ? { badges: [o.badge] } : {}) });
const range = (a, b) => Array.from({ length: b - a + 1 }, (_, n) => a + n);
const row = (id, title, items, ref) => ({ id, title, titleEn: title, ...(ref ? { ref } : {}), items });
const full = () => ({
  at: Date.now(), seenAt: 0, hidden: 0, genre: { m1: 15 }, fresh: range(60, 64).map((i) => card(i)),
  rows: [
    row("seen", "Seguir viendo", [card(30, { kind: "series", badge: "T1 · E2" }), card(31)]),
    row("home.1", "Tendencias", range(1, 12).map((i) => card(i, i === 2 ? { nob: true } : {}))),
    row("home.4", "Nuevos capítulos este mes", range(40, 47).map((i) => card(i, { kind: "series", badge: "T2 · E5" })), "browse:h:a:4"),
    row("home.5", "Estrenos", range(50, 57).map((i) => card(i)), "browse:h:a:5"),
    row("recent", "Películas recién agregadas", range(70, 77).map((i) => card(i)), "browse:recent"),
    row("cat.1", "Anime", range(80, 87).map((i) => card(i)), "browse:g:a:1"),
  ],
});
const check = (tree) => checkScreenTree(tree, "es", undefined, { apiVersion: 35 });

/** The data with no history: the hero is then the trending row. */
const noSeen = (d) => ({ ...d, rows: d.rows.filter((r) => r.id !== "seen") });

test("heroSlides: at most 5, only titles with a backdrop, from the first curated row", () => {
  const s = heroSlides(noSeen(full()));
  assert.equal(s.length, 5);
  assert.ok(s.every((x) => x.backdrop));
  assert.deepEqual(s.map((x) => x.ref), ["m:1", "m:3", "m:4", "m:5", "m:6"], "m:2 has no backdrop");
  assert.equal(s[0].tag, "TENDENCIA #1");
  assert.match(s[0].sub, /^Película · 2020 · Drama$/);
  assert.match(s[0].subEn, /^Movie · 2020 · Drama$/);
});

test("heroSlides: no curated rows (fresh install, file not downloaded, partial import) falls back to the newest with a backdrop", () => {
  for (const rows of [[], [row("home.1", "Tendencias", [])], [row("home.1", "Tendencias", [card(1, { nob: true }), card(2, { nob: true })])]]) {
    const s = heroSlides({ ...full(), rows });
    assert.deepEqual(s.map((x) => x.ref), ["m:60", "m:61", "m:62", "m:63", "m:64"]);
    assert.equal(s[0].tag, "NUEVO");
  }
  assert.deepEqual(heroSlides({ rows: [], fresh: [] }), []);
  assert.deepEqual(heroSlides(null), []);
});

test("heroSlides: a kind keeps the titles of that kind", () => {
  const d = full();
  d.rows[1].items = [...range(1, 6).map((i) => card(i)), ...range(7, 12).map((i) => card(i, { kind: "series" }))];
  assert.deepEqual(heroSlides(noSeen(d), "s").map((x) => x.ref), ["s:7", "s:8", "s:9", "s:10", "s:11"]);
});

test("top10: the first 10 of the curated row, and nothing when there are fewer", () => {
  assert.equal(top10(full()).length, 10);
  assert.deepEqual(top10(full()).map((c) => c.ref).slice(0, 3), ["m:1", "m:2", "m:3"]);
  const d = full();
  d.rows[1].items = d.rows[1].items.slice(0, 9);
  assert.deepEqual(top10(d), []);
  assert.deepEqual(top10({ rows: [], fresh: [] }), []);
});

test("moodTiles: the six moods and their genre codes", () => {
  assert.deepEqual(moodTiles().map((m) => [m.code, m.label]), [[13, "Para reír"], [10, "Adrenalina"], [19, "Miedo"], [22, "Romance"], [17, "Fantasía"], [23, "Ciencia ficción"]]);
  assert.ok(moodTiles().every((m) => m.labelEn));
});

for (const on of [true, false]) {
  test(`homeView, caps ${on ? "on" : "off"}: valid tree, no drops, within the limits`, () => {
    const tree = homeView(ctx(on), full());
    const r = check(tree);
    assert.deepEqual(r.dropped, []);
    assert.ok(countNodes(r.tree) <= 600, "nodes " + countNodes(r.tree));
    assert.ok(nodes(tree).filter((n) => n.animate).length <= 24);
    console.log(`home phone caps ${on ? "on" : "off"}: ${countNodes(r.tree)} nodes`);
  });
}

test("homeView: rows in order, wide history, Top 10 with numbers, new-episode badges, moods before Estrenos", () => {
  const tree = homeView(ctx(true), full());
  const col = nodes(tree).find((n) => n.key === "homeRows");
  assert.ok(!col.children.some((n) => n.key === "rail-seen"), "the hero shows the history: its row is not repeated");
  const kept = nodes(homeView({ ...ctx(true), device: "tv" }, full())).some((n) => n.key === "rail-seen");
  void kept;
  const noHist = nodes(homeView(ctx(true), noSeen(full()))).find((n) => n.key === "homeRows");
  assert.deepEqual(noHist.children.map((n) => n.key), ["top10", "rail-home_4", "moods", "rail-home_5", "rail-recent", "rail-cat_1"]);
  // the history row itself (wide cards, the episode as a badge) where the hero does not show it: a history with no backdrop
  const bare = { ...full(), rows: full().rows.map((r) => (r.id === "seen" ? { ...r, items: r.items.map(({ backdrop, ...c }) => c) } : r)) };
  const col2 = nodes(homeView(ctx(true), bare)).find((n) => n.key === "homeRows");
  assert.deepEqual(col2.children.map((n) => n.key), ["rail-seen", "top10", "rail-home_4", "moods", "rail-home_5", "rail-recent", "rail-cat_1"]);
  const seen = col2.children[0];
  assert.deepEqual(seen.items[0].badges, ["T1 · E2"]);
  const news = col2.children[2];
  assert.ok(news.items.every((i) => i.badges && i.badges[0] === "T2 · E5"));
  assert.ok(news.items.every((i) => i.backdrop), "cards keep their backdrop: the person's card style (Ajustes › Inicio) picks the shape, a landscape card never crops a poster");
  const top = nodes(col2.children[1]);
  const numbers = top.filter((n) => n.key && n.key.startsWith("topN-"));
  assert.deepEqual(numbers.map((n) => n.alt), range(1, 10).map(String), "the numbers 1 to 10, drawn as outlined pictures");
  assert.ok(numbers.every((n) => n.type === "Image" && n.url.startsWith("data:image/png;base64,")));
  const mood = nodes(col2.children[3]).filter((n) => n.key && n.key.startsWith("mood-") && n.onTap);
  assert.deepEqual(mood.map((n) => n.onTap.go.browse.ref), ["13", "10", "19", "22", "17", "23"].map((c) => "browse:g:a:" + c));
});

test("homeView: no history and no Top 10 leave those rows out; moods stay", () => {
  const d = full();
  d.rows = d.rows.filter((r) => r.id !== "seen");
  d.rows[0].items = d.rows[0].items.slice(0, 5);
  const col = nodes(homeView(ctx(true), d)).find((n) => n.key === "homeRows");
  assert.deepEqual(col.children.map((n) => n.key), ["rail-home_4", "moods", "rail-home_5", "rail-recent", "rail-cat_1"]);
});

test("homeView: the hero's buttons play and open the title; a tap on the slide opens it", () => {
  const tree = homeView(ctx(true), noSeen(full()));
  const all = nodes(tree);
  const watch = all.find((n) => n.key === "watch-m1");
  assert.deepEqual(watch.onPressed.go.play, { ref: "m:1", kind: "movie", id: "m1", title: "Titulo 1" });
  assert.deepEqual(all.find((n) => n.key === "info-m1").onPressed.go.title, { ref: "m:1", kind: "movie", id: "m1", title: "Titulo 1" });
  assert.deepEqual(all.find((n) => n.key === "slide-m1").onTap.go.title.ref, "m:1");
  assert.equal(all.find((n) => n.type === "PageView").autoPlayMs, 6000);
});

test("homeView: nothing is hidden under the floating controls or the system bars", () => {
  const tree = homeView(ctx(true), noSeen(full()));
  const all = nodes(tree);
  const pill = all.find((n) => n.key === "menuPill");
  assert.ok(pos(pill).top >= INSETS.top + 8);
  assert.ok(pos(pill).left >= INSETS.left + 8);
  const holder = all.find((n) => n.key === "searchHolder");
  assert.ok(pos(holder).right >= INSETS.right + 56);
  assert.ok(pos(holder).top >= INSETS.top + 8);
  assert.ok(all.find((n) => n.key === "homeEnd").h >= INSETS.bottom + 16, "the last row clears the gesture bar");
  const text = all.find((n) => n.key === "slideText-m1");
  assert.ok(pos(text).left >= 20 + INSETS.left && pos(text).right >= 20 + INSETS.right);
  const col = all.find((n) => n.key === "homeRows");
  assert.ok(col.padding.start >= 16 + INSETS.left && col.padding.end >= 16 + INSETS.right);
});

test("homeView: the hero runs under the pill (no top inset); without titles the rows start below it", () => {
  const tree = homeView(ctx(true), { ...full(), rows: [], fresh: [] });
  const all = nodes(tree);
  assert.ok(!all.some((n) => n.key === "cineTop"), "inset:false");
  assert.ok(all.find((n) => n.key === "heroGap").h >= INSETS.top + 8 + 40);
  assert.deepEqual(check(tree).dropped, []);
});

test("homeView: skeletons while the data is not in, a timer only while it loads, a retry when it failed", () => {
  const wait = homeView(ctx(true, { homeLoad: true }), null);
  assert.deepEqual(wait.every, { ms: 1000, event: "homeTick" });
  assert.ok(nodes(wait).some((n) => n.key === "heroSkeleton"));
  assert.deepEqual(check(wait).dropped, []);
  assert.ok(!homeView(ctx(true), full()).every, "no timer with the data in");
  const bad = homeView(ctx(true, { homeFailed: true }), null);
  assert.equal(nodes(bad).find((n) => n.key === "loadFailed").action.onTap, "homeRetry");
  assert.deepEqual(check(bad).dropped, []);
});

// ---- through the plugin: the data is loaded by an event and the screen draws it ----

import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import { createKino } from "../sdk/kino-shim.mjs";
import { step } from "../src/catalog/sync.js";
import { key, release, gc } from "./helpers.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(readFileSync(join(root, "kino-plugin.json"), "utf8"));
const RESOLVER = "xuper-plugin/kino-plugin-kino-resolver";
const installed = { [RESOLVER]: true };
const main = { name: "main", params: {} };
const PRE = [["https://voe.test/e/", "voe.test", null]];
const IMG = ["https://img.test/p/", "https://img.test/b/"];
const mv = (i, o = {}) => ({ i: String(i), k: "m", tm: 900000 + Number(i), t: `Peli ${i}`, y: 2000, g: gc("Drama"), p: [0, `${i}.jpg`], ...(o.nob ? {} : { b: [1, `${i}.jpg`] }), s: [[0, `m${i}`, "L8"]] });
const sr = (i) => ({ i: String(i), k: "s", tm: 900000 + Number(i), t: `Serie ${i}`, y: 2010, g: gc("Drama"), p: [0, `${i}.jpg`], b: [1, `${i}.jpg`], e: [[1, 1, [[0, `s${i}`, "L8"]]]] });
let dir, seq = 0;
test.before(() => { dir = mkdtempSync(join(tmpdir(), "mv-uihome-")); });
test.after(() => { delete globalThis.kino; rmSync(dir, { recursive: true, force: true }); });

async function setup(titles, curated) {
  const rel = release();
  const part = rel.put("base-1-part-00.json.gz.enc", { v: 1, type: "base", base: 1, part: 0, parts: 1, seq: 5, pre: PRE, img: IMG, titles }, { titles: titles.length });
  const f = curated ? rel.put("home.json.gz.enc", { v: 1, at: 1, rows: curated }, { at: "2026-12-01T00:00:00Z" }) : null;
  rel.setIndex({ schema: 1, cipher: "aes-256-gcm", head: 5, at: "2026-12-01T00:00:00Z", base: { id: 1, seq: 5, parts: [part] }, chunks: [], oldest: 5, ...(f ? { home: f } : {}) });
  const { kino } = createKino(manifest, { fetchImpl: rel.fetchImpl, storageFile: join(dir, `s-${randomBytes(4).toString("hex")}.json`) });
  globalThis.kino = { ...kino, secret: () => key, meta: undefined };
  for (let n = 0; n < 100; n++) if ((await step({ key })).done) break;
  return { plugin: await import(`../src/plugin.js?ui=${++seq}`), data: await import(`../src/data/home.js?ui=${seq}`) };
}
const ev = (name, state) => ({ name, state, route: main, device: "phone" });
const draw = (plugin, state, on = true) => plugin.screen({ ...ctx(on), state, installed, route: main });

test("phone home through the plugin: open asks for the data, the timer loads it, the tree draws hero and rows", async () => {
  const titles = [...range(1, 12).map((i) => mv(i)), ...range(21, 30).map(sr)];
  const { plugin } = await setup(titles, [{ r: 1, ids: range(1, 12).map(String) }, { r: 4, ids: range(21, 28).map(String) }, { r: 5, ids: range(5, 12).map(String) }]);
  let state = (await plugin.screenEvent(ev("open", {}))).state;
  assert.equal(state.homeLoad, true, "no data yet: the load is asked for");
  const wait = await draw(plugin, state);
  assert.ok([].concat(wait.every).some((e) => e.event === "homeTick" && e.ms === 1000), "the load timer (beside the catch-up's)");
  assert.ok(nodes(wait).some((n) => n.key === "carWaitPoster"), "the design's loading page");
  state = { ...state, ...(await plugin.screenEvent(ev("homeTick", state))).state };
  assert.equal(state.homeLoad, false);
  const tree = await draw(plugin, state);
  assert.ok(![].concat(tree.every || []).some((e) => e.event === "homeTick"), "no load timer once it is in");
  const r = check(tree);
  assert.deepEqual(r.dropped, []);
  console.log(`home phone (plugin): ${countNodes(r.tree)} nodes`);
  const all = nodes(tree);
  assert.deepEqual(all.filter((n) => /^carWatch-/.test(n.key || "")).map((n) => n.key), ["carWatch-m1", "carWatch-m2", "carWatch-m3", "carWatch-m4", "carWatch-m5"]);
  const order = all.find((n) => n.key === "home-scroll").items.map((n) => n.key);
  assert.deepEqual(order.filter((k) => /^car(TopRow|-.*-row)$/.test(k)), ["carTopRow", "car-home_4-row", "car-home_5-row", "car-recent-row", "car-recentTv-row"]);
  const badges = all.filter((n) => /^car-home_4-.*-bt$/.test(n.key || ""));
  assert.ok(badges.length && badges.every((n) => /^T\d+ · E\d+$/.test(n.text)), "the latest episode as the badge");
  state = { ...state, ...(await plugin.screenEvent(ev("nav.home", state))).state };
  assert.ok(!state.homeLoad, "the data in memory is not read again");
});

test("phone home: with no curated rows the hero is the newest with a backdrop and there is no Top 10", async () => {
  const { plugin } = await setup([...range(1, 6).map((i) => mv(i, i === 6 ? { nob: true } : {})), mv(7, { nob: true }), sr(8)]);
  let state = (await plugin.screenEvent(ev("open", {}))).state;
  state = { ...state, ...(await plugin.screenEvent(ev("homeTick", state))).state };
  const tree = await draw(plugin, state);
  assert.deepEqual(check(tree).dropped, []);
  const all = nodes(tree);
  assert.equal(all.filter((n) => /^carWatch-/.test(n.key || "")).length, 5);
  assert.ok(all.every((n) => n.key !== "carTopRow"));
  assert.ok(all.filter((n) => /^carTag-/.test(n.key || "")).every((n) => n.text === "NUEVO"));
});

test("phone home: a failing load shows the retry; retry asks again; without caps it is the merged-bar layout", async () => {
  const { plugin } = await setup([mv(1)]);
  let state = (await plugin.screenEvent(ev("open", {}))).state;
  state = { ...state, ...(await plugin.screenEvent(ev("homeTick", state))).state };
  state = { ...state, ...(await plugin.screenEvent(ev("homeRetry", state))).state };
  assert.equal(state.homeLoad, true);
  assert.equal(state.homeFailed, false);
  const off = await draw(plugin, state, false);
  assert.ok(!off.immersive);
  assert.equal(off.appBar.mergeWithKinoBar, true);
  assert.deepEqual(check(off).dropped, []);
});

test("home data: the languages of a title, its first genre and its languages reach the hero", async () => {
  const titles = [{ ...mv(1), l: "SL" }, { ...mv(2), l: "E" }, mv(3), { ...sr(4), l: "LES" }, mv(5), mv(6)];
  const { plugin } = await setup(titles, [{ r: 1, ids: ["4", "1", "2", "3", "5", "6"] }]);
  let state = (await plugin.screenEvent(ev("open", {}))).state;
  state = { ...state, ...(await plugin.screenEvent(ev("homeTick", state))).state };
  // the TV's hero has the line; the phone's has the tag and the title only
  const all = nodes(await plugin.screen({ ...ctx(true), device: "tv", state, installed, route: main }));
  assert.equal(all.find((n) => n.key === "tvLine-s4").text, "Serie · 2010 · Drama · Latino · Castellano · Subtitulado");
  assert.equal(all.find((n) => n.key === "tvLine-s4").textEn, "Series · 2010 · Drama · Latin Spanish · Castilian · Subtitled");
  assert.equal(all.find((n) => n.key === "tvLine-m1").text, "Película · 2000 · Drama · Latino · Subtitulado", "in the fixed order, whatever the order of the record");
  assert.equal(all.find((n) => n.key === "tvLine-m3").text, "Película · 2000 · Drama", "no languages known, none said");
  assert.deepEqual(all.find((n) => n.key === "tvWatch-s4").onTap.go.play.ref, "s:4", "a series: its own ref (Kino opens its page and offers the resume)");
});

// ---- review follow-ups: depth, the timer, the data's freshness, the mosaic, the insets ----

const depthOf = (n, d = 1) => Math.max(d, ...Object.values(n).flatMap((v) => (Array.isArray(v) ? v : [v])).filter((v) => v && typeof v === "object").map((v) => (typeof v.type === "string" ? depthOf(v, d + 1) : depthOf(v, d))));

test("homeView: Kino's depth limit (10) has two levels to spare on the phone, caps on and off", () => {
  for (const on of [true, false]) {
    const d = depthOf(homeView(ctx(on), full()));
    assert.ok(d <= 8, `depth ${d} (caps ${on})`);
  }
});

test("moods: a 2-column mosaic of the six tiles on the phone (a sideways row on the TV)", () => {
  const all = nodes(homeView(ctx(true), full()));
  const grid = all.find((n) => n.key === "moodsGrid");
  assert.equal(grid.type, "GridView");
  assert.equal(grid.columns, 2);
  assert.equal(grid.children.length, 6);
  assert.deepEqual(check(homeView(ctx(true), full())).dropped, []);
});

test("homeView: a side inset up to 48 dp is cleared by the rows (the padding is on Kino's scale, 48 at most)", () => {
  const wide = { device: "phone", state: {}, caps: ["immersive"], insets: { top: 0, bottom: 0, left: 44, right: 40 } };
  const col = nodes(homeView(wide, full())).find((n) => n.key === "homeRows");
  assert.ok(col.padding.start >= 44 && col.padding.end >= 40);
  assert.deepEqual(check(homeView(wide, full())).dropped, []);
});

test("homeView: with no data and no failure the load timer runs even when no state flag asked for it (skeletons never last forever)", () => {
  const wait = homeView(ctx(true, {}), null);
  assert.deepEqual(wait.every, { ms: 1000, event: "homeTick" });
  assert.ok(!homeView(ctx(true, { homeFailed: true }), null).every, "after a failure: the retry button, no timer");
});

test("home timer: Retry gives it a new name (homeTick.<n>) and that name is handled", async () => {
  const { plugin } = await setup([mv(1), mv(2), mv(3), mv(4), mv(5), mv(6)], [{ r: 1, ids: ["1", "2", "3", "4", "5", "6"] }]);
  let state = (await plugin.screenEvent(ev("open", {}))).state;
  state = { ...state, ...(await plugin.screenEvent(ev("homeRetry", state))).state };
  assert.equal(state.homeGen, 1);
  const tree = await draw(plugin, state);
  assert.ok([].concat(tree.every).some((e) => e.event === "homeTick.1" && e.ms === 1000), "the new name");
  state = { ...state, ...(await plugin.screenEvent(ev("homeTick.1", state))).state };
  assert.equal(state.homeLoad, false, "the generation's tick loads the data");
  assert.ok(![].concat((await draw(plugin, state)).every || []).some((e) => /^homeTick/.test(e.event)));
  state = { ...state, ...(await plugin.screenEvent(ev("homeRetry", state))).state };
  assert.equal(state.homeGen, 2);
});

test("home data is tied to the catalog: a sync or an import (seq, titles) makes it stale", async () => {
  const { plugin, data } = await setup([mv(1), mv(2), mv(3), mv(4), mv(5), mv(6)], [{ r: 1, ids: ["1", "2", "3", "4", "5", "6"] }]);
  let state = (await plugin.screenEvent(ev("open", {}))).state;
  state = { ...state, ...(await plugin.screenEvent(ev("homeTick", state))).state };
  assert.equal(data.homeStale(), false);
  globalThis.kino.storage.set("seq", String(Number(globalThis.kino.storage.get("seq")) + 1));
  assert.equal(data.homeStale(), true, "the catalog moved on");
  await data.loadHome();
  assert.equal(data.homeStale(), false);
  globalThis.kino.storage.set("titles", String(Number(globalThis.kino.storage.get("titles")) + 3));
  assert.equal(data.homeStale(), true, "more titles came in");
});

test("degraded phone: the arrow in the bar is labelled Atrás / Back (it leaves the screen)", async () => {
  const tree = homeView(ctx(false), full());
  const lead = tree.appBar.leading;
  assert.equal(lead.icon, "arrow_back");
  assert.equal(lead.labelText, "Atrás");
  assert.equal(lead.labelTextEn, "Back");
});

test("moods on the phone: each tile of the 2-column mosaic fills its cell (text would wrap it); the TV's row keeps its width", () => {
  const tiles = nodes(homeView(ctx(true), full())).filter((n) => n.key && n.key.startsWith("mood-") && n.onTap);
  assert.equal(tiles.length, 6);
  assert.ok(tiles.every((n) => n.fill === true));
  const row = nodes(moodsNode({ row: true })).filter((n) => n.key && n.key.startsWith("mood-") && n.onTap);
  assert.ok(row.every((n) => n.w === 160 && !n.fill));
});

test("isHomeTick: homeTick and homeTick.<n> only (the names homeTickEvent gives), not homeTick-1 or other text", () => {
  for (const n of ["homeTick", "homeTick.1", "homeTick.42"]) assert.equal(isHomeTick(n), true, n);
  for (const n of ["homeTick-1", "homeTick.", "homeTick.x", "homeTicks", "xhomeTick", "tick", undefined, 7]) assert.equal(isHomeTick(n), false, String(n));
  assert.equal(isHomeTick(homeTickEvent({ homeGen: 3 })), true);
});

test("Top 10: each number overlaps its poster (a stack: the poster first, the outlined digit over its left edge), the cell has no fill of its own", () => {
  const top = nodes(homeView(ctx(true), full())).find((n) => n.key === "top10");
  const cells = nodes(top).filter((n) => n.key && n.key.startsWith("top-") && n.onTap);
  assert.equal(cells.length, 10);
  for (const c of cells) {
    assert.equal(c.type, "Stack");
    assert.ok(!c.background && !c.fill, "no surface behind the digit");
    const [poster, num] = c.children;
    assert.ok(poster.key.startsWith("topPoster-") && num.key.startsWith("topN-"), "the digit is drawn over the poster");
    assert.equal(num.positioned.left, 0);
    assert.ok(poster.positioned.left > 0 && poster.positioned.left < num.w, "the poster starts under the digit's right part");
    assert.ok(c.w > poster.positioned.left && c.h >= poster.h, "the cell holds both");
  }
  assert.deepEqual(check(homeView(ctx(true), full())).dropped, []);
});

test("hero: a title with a logo shows the logo picture (contain, left, 96 dp) instead of the title text; one without keeps the text", () => {
  const LOGO_URL = "https://image.tmdb.org/t/p/w500/l.png";
  const d = { ...noSeen(full()), logo: { m1: LOGO_URL } };
  const all = nodes(homeView(ctx(true), d));
  const logo = all.find((n) => n.key === "slideLogo-m1");
  assert.ok(logo && logo.type === "Image" && logo.url === LOGO_URL && logo.fit === "contain" && logo.h === 96);
  assert.equal(logo.alt, "Titulo 1", "its meaning is the title");
  assert.ok(!all.some((n) => n.key === "slideTitle-m1"), "no text title beside it");
  assert.ok(all.some((n) => /^slideTitle-/.test(n.key || "") && n.key !== "slideTitle-m1"), "a title with none keeps its text");
  assert.deepEqual(check(homeView(ctx(true), d)).dropped, []);
});

test("immersive phone hero: the scroll starts at the screen's top, the hero is its first child and its picture is a 480 dp box from top 0 (a picture with no height would be 16:9 and float in the middle)", () => {
  const tree = homeView(ctx(true), full());
  const all = nodes(tree);
  const scroll = all.find((n) => n.key === "home-scroll");
  assert.deepEqual(scroll.positioned, { top: 0, left: 0, right: 0, bottom: 0 });
  assert.ok(!all.some((n) => n.key === "cineTop"), "no top spacer: the body is not pushed under the pill");
  const hero = scroll.children[0];
  assert.equal(hero.h, 480);
  const first = nodes(hero).find((n) => n.key && n.key.startsWith("slideImage-"));
  assert.equal(first.positioned.top, 0);
  assert.equal(first.h, 480, "the picture's own height, not a 16:9 default");
  const scrim = nodes(hero).find((n) => n.key && n.key.startsWith("scrim-"));
  assert.equal(scrim.h, 240);
  assert.equal(scrim.positioned.bottom, 0);
});

test("hero with history: the history's titles replace the trending slides (newest first, with a backdrop, at most 5, a series with its episode); the history row is not repeated; none of that kind: as before", () => {
  const d = full();
  d.rows[0].items = [card(30, { kind: "series", badge: "T1 · E2" }), card(31, { nob: true }), card(32), card(33), card(34), card(35), card(36), card(1)];
  const s = heroSlides(d);
  assert.deepEqual(s.map((x) => x.ref), ["s:30", "m:32", "m:33", "m:34", "m:35"], "five of the history with a backdrop, newest first");
  assert.ok(s.every((x) => x.tag === "SIGUE VIENDO" && x.tagEn === "CONTINUE"));
  assert.match(s[0].sub, /^Serie · 2020 · T1 · E2$/);
  assert.match(s[0].subEn, /T1 · E2$/);
  assert.equal(s[1].sub, "Película · 2020", "a movie has no episode");
  const all = nodes(homeView(ctx(true), d));
  assert.ok(all.some((n) => n.key === "watch-s30" && n.onPressed.go.play.ref === "s:30"), "Ver ahora as before");
  assert.ok(!all.some((n) => n.key === "rail-seen") && !all.some((n) => n.key === "slide-m2"), "no history row, no trending slide");
  // a kind section: the history of that kind; none of that kind: the trending row of the kind
  const m = heroSlides({ ...d, rows: d.rows.map((r) => (r.id === "seen" ? { ...r, items: r.items.filter((c) => c.kind === "movie") } : r)) }, "m");
  assert.ok(m.length && m.every((x) => x.tag === "SIGUE VIENDO" && x.kind === "movie"));
  const none = heroSlides({ ...d, rows: d.rows.map((r) => (r.id === "seen" ? { ...r, items: r.items.filter((c) => c.kind === "series") } : r)) }, "m");
  assert.ok(none.length && none.every((x) => /^TENDENCIA/.test(x.tag)), "no history of that kind: as today");
  // a category never shows the history in its hero
  assert.ok(heroSlides({ ...d, rows: d.rows.filter((r) => r.id === "seen"), noMoods: true, fresh: [card(40)] }).every((x) => x.tag === "NUEVO"));
});
