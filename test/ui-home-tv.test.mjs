// P3: the TV's Cine home: the focus-driven backdrop and text (Kino's focusDetails slots, asserted on the RAW tree: the SDK copy
// here does not know focusData / focusSlot yet and ignores both silently, so checkScreenTree drops nothing for them), the top text
// nav, the Top 10 with giant numbers, and the layout without those capabilities.
import { test } from "node:test";
import assert from "node:assert/strict";
import { checkScreenTree, countNodes } from "../sdk/screen.mjs";
import { tvHomeView as view, focusDataOf, INFO_H } from "../src/ui/tv.js";

// The hero-and-rows layout is the sections' (Inicio is La cartelera: always-new-home.test.mjs), so it is drawn as one.
const tvHomeView = (c, d, o) => view(c, d, { section: "kind.m", ...o });

const ZERO = { top: 0, bottom: 0, left: 0, right: 0 };
const ctx = (caps, state = {}) => ({ device: "tv", state, ...(caps ? { caps, insets: ZERO } : {}) });
const ON = ["immersive", "focusDetails"];
const nodes = (t, out = []) => {
  if (Array.isArray(t)) { for (const x of t) nodes(x, out); return out; }
  if (!t || typeof t !== "object") return out;
  if (typeof t.type === "string") out.push(t);
  for (const v of Object.values(t)) if (v && typeof v === "object") nodes(v, out);
  return out;
};
const depth = (n, d = 1) => Math.max(d, ...Object.values(n).flatMap((v) => (Array.isArray(v) ? v : [v])).filter((v) => v && typeof v === "object").map((v) => (typeof v.type === "string" ? depth(v, d + 1) : depth(v, d))));
const card = (i, o = {}) => ({ id: (o.kind === "series" ? "s" : "m") + i, ref: (o.kind === "series" ? "s:" : "m:") + i, title: `Titulo ${i}`, kind: o.kind || "movie", year: 2020,
  poster: `https://img.test/p/${i}.jpg`, ...(o.nob ? {} : { backdrop: `https://img.test/b/${i}.jpg` }), ...(o.badge ? { badges: [o.badge] } : {}) });
const range = (a, b) => Array.from({ length: b - a + 1 }, (_, n) => a + n);
const row = (id, title, items, ref) => ({ id, title, titleEn: title, ...(ref ? { ref } : {}), items });
const full = () => ({
  at: Date.now(), seenAt: 0, hidden: 0, genre: { m1: 15, s30: 15 }, lang: { m1: "LE", s30: "LES" }, fresh: range(60, 64).map((i) => card(i)),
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
const SLOTS = ["backdrop", "title", "subtitle"];
/** The cards of a TV home: with focusDetails they are titleCard nodes (an item with the node's focusData), else a titleRail's items. */
const cards = (tree) => [...nodes(tree).filter((n) => n.type === "titleCard" && !n.key.endsWith("-more")).map((n) => ({ ...n.item, focusData: n.focusData })), ...nodes(tree).filter((n) => n.type === "titleRail").flatMap((r) => r.items)];

for (const [label, caps] of [["caps on", ON], ["caps off", null], ["only focusDetails", ["focusDetails"]], ["only immersive", ["immersive"]]]) {
  test(`tvHomeView, ${label}: valid tree, no drops, within the limits and Kino's depth with room to spare`, () => {
    const tree = tvHomeView(ctx(caps), full());
    const r = check(tree);
    assert.deepEqual(r.dropped, []);
    assert.ok(countNodes(r.tree) <= 600, "nodes " + countNodes(r.tree));
    assert.ok(nodes(tree).filter((n) => n.animate).length <= 24);
    assert.ok(depth(tree) <= 8, "depth " + depth(tree));
    assert.equal(!!tree.immersive, !!(caps && caps.includes("immersive")));
    const keys = nodes(tree).map((n) => n.key).filter(Boolean);
    assert.equal(new Set(keys).size, keys.length, "keys are unique");
    console.log(`home tv ${label}: ${countNodes(r.tree)} nodes`);
  });
}

test("focusDetails on: every card carries focusData with its backdrop, title, line and ref; exactly one node per slot", () => {
  const tree = tvHomeView(ctx(ON), full());
  const all = nodes(tree);
  for (const slot of SLOTS) assert.equal(all.filter((n) => n.focusSlot === slot).length, 1, slot);
  assert.equal(all.find((n) => n.focusSlot === "backdrop").type, "Image");
  assert.equal(all.find((n) => n.focusSlot === "title").type, "Text");
  assert.equal(all.find((n) => n.focusSlot === "subtitle").type, "Text");
  assert.ok(!all.some((n) => n.focusSlot === "play" || n.key === "tvPlay"), "no Ver ahora in the head");
  assert.ok(!all.some((n) => n.type === "titleRail"), "no titleRail: its items are no nodes and Kino would ignore their focusData");
  const rows = all.filter((n) => n.type === "SingleChildScrollView" && n.key && n.key.startsWith("rail-"));
  assert.ok(rows.length >= 5);
  for (const it of cards(tree)) {
    assert.ok(it.focusData, "focusData on " + it.id);
    assert.equal(it.focusData.backdrop, `https://img.test/b/${it.id.slice(1)}.jpg`);
    assert.equal(it.focusData.title, it.title);
    assert.equal(it.focusData.titleEn, it.title);
    assert.ok(it.focusData.subtitle && it.focusData.subtitleEn);
  }
  const movie = cards(tree).find((i) => i.id === "m51");
  assert.equal(movie.focusData.ref, "m:51");
  assert.ok("backdrop" in movie, "the card keeps its backdrop (a landscape card never crops the poster); it is in focusData too");
  const tops = all.filter((n) => n.key && n.key.startsWith("top-"));
  assert.equal(tops.length, 10);
  assert.ok(tops.every((n) => n.focusData && n.focusData.title && n.focusData.ref));
  assert.ok(!tops.find((n) => n.key === "top-m2").focusData.backdrop, "a title with no backdrop sends none: the slot keeps the last one");
});

test("focusData: the line has type, year, genre and the languages (both languages of the app); kind, id and the card's own ref (a series' s:<id>)", () => {
  const d = full();
  const m = focusDataOf(d, card(1));
  assert.equal(m.subtitle, "Película · 2020 · Drama · Latino · Castellano");
  assert.equal(m.subtitleEn, "Movie · 2020 · Drama · Latin Spanish · Castilian");
  assert.equal(m.ref, "m:1");
  assert.deepEqual([m.kind, m.id], ["movie", "m1"]);
  for (const c of [card(30, { kind: "series" }), card(40, { kind: "series" })]) {
    const f = focusDataOf(d, c);
    assert.deepEqual([f.ref, f.kind, f.id], ["s:" + c.id.slice(1), "series", c.id], "history or not: the series' own ref");
  }
  assert.equal(focusDataOf(d, card(40, { kind: "series" })).subtitle, "Serie · 2020");
});

test("focusDetails on: the slots start on the first card (what Kino reads itself)", () => {
  const tree = tvHomeView(ctx(ON), full());
  const all = nodes(tree);
  const first = cards(tree)[0]; // Seguir viendo's: a series with history
  assert.equal(first.id, "s30");
  assert.equal(all.find((n) => n.focusSlot === "backdrop").url, first.focusData.backdrop);
  assert.equal(all.find((n) => n.focusSlot === "title").text, "Titulo 30");
  assert.equal(all.find((n) => n.focusSlot === "subtitle").text, first.focusData.subtitle);
  const d = full();
  d.rows = d.rows.filter((r) => r.id !== "seen");
  const t2 = nodes(tvHomeView(ctx(ON), d));
  assert.equal(t2.find((n) => n.focusSlot === "title").text, "Titulo 1");
});

test("focusDetails off: no focusSlot or focusData at all, the backdrop and text of the first Tendencias title, fixed", () => {
  const tree = tvHomeView(ctx(["immersive"]), { ...full(), rows: full().rows.filter((r) => r.id !== "seen") });
  const text = JSON.stringify(tree);
  assert.ok(!text.includes("focusSlot") && !text.includes("focusData"));
  const all = nodes(tree);
  assert.equal(all.find((n) => n.key === "tvBackdrop").url, "https://img.test/b/1.jpg");
  assert.equal(all.find((n) => n.key === "tvTitle").text, "Titulo 1");
  assert.equal(all.find((n) => n.key === "tvSub").text, "Película · 2020 · Drama · Latino · Castellano");
  assert.ok(!all.some((n) => n.key === "tvPlay" || n.key === "tvInfo"), "no buttons in the head");
  const none = tvHomeView(ctx(null), full());
  assert.ok(!JSON.stringify(none).includes("focus"), "an old Kino: nothing it does not know");
  assert.ok(!none.immersive);
});

test("the Top 10 of the week: ten numbered pictures beside the posters, none when there are fewer than ten", () => {
  const all = nodes(tvHomeView(ctx(ON), full()));
  const top = all.find((n) => n.key === "top10");
  assert.equal(nodes(top).find((n) => n.type === "Text").text, "Top 10 de la semana");
  const numbers = nodes(top).filter((n) => n.key && n.key.startsWith("topN-"));
  assert.deepEqual(numbers.map((n) => n.alt), range(1, 10).map(String));
  assert.ok(numbers.every((n) => n.type === "Image" && /^data:image\/png;base64,/.test(n.url) && n.h === 120));
  assert.equal(nodes(top).filter((n) => n.key && n.key.startsWith("topPoster-")).length, 10);
  const d = full();
  d.rows[1].items = d.rows[1].items.slice(0, 9);
  assert.ok(!nodes(tvHomeView(ctx(ON), d)).some((n) => n.key === "top10"));
});

test("every part is reachable by the D-pad: the nav, the play button, each row and Kino's own Close (we draw none)", () => {
  for (const caps of [ON, null]) {
    const tree = tvHomeView(ctx(caps), full());
    const all = nodes(tree);
    const nav = all.filter((n) => n.type === "IconButton" && n.key && n.key.startsWith("nav-"));
    assert.ok(nav.length === 2 && nav.every((n) => n.onPressed));
    assert.equal(all.find((n) => n.type === "tabs").tabs.length, 7);
    assert.ok(all.filter((n) => n.type === "titleRail" || (n.type === "SingleChildScrollView" && n.key && n.key.startsWith("rail-"))).length >= 5);
    assert.ok(all.some((n) => n.key === "moods") && all.some((n) => n.key === "top10"));
    assert.ok(!all.some((n) => n.onPressed === "close_screen" || (n.onPressed && n.onPressed.go && n.onPressed.go.close)));
    // the rows are one scroll under a fixed head: a focus move scrolls them, the head and the backdrop never go
    const list = all.find((n) => n.key === "tvRows");
    assert.equal(list.type, "SingleChildScrollView");
    assert.equal(list.positioned.top, 240);
    assert.equal(all.find((n) => n.key === "tvHead").positioned.height, 240);
  }
});

test("the TV's nav marks the section; a section's rows are the kind's", () => {
  const tree = tvHomeView(ctx(ON), full(), { section: "kind.s", kind: "s" });
  assert.equal(nodes(tree).find((n) => n.type === "tabs").value, "kind.s");
  assert.deepEqual(check(tree).dropped, []);
});

test("without data: the loading view with its timer; after a failure the retry", () => {
  const wait = tvHomeView(ctx(ON, { homeLoad: true }), null);
  assert.deepEqual(wait.every, { ms: 1000, event: "homeTick" });
  assert.deepEqual(check(wait).dropped, []);
  const bad = tvHomeView(ctx(ON, { homeFailed: true }), null);
  assert.equal(nodes(bad).find((n) => n.key === "loadFailed").action.onTap, "homeRetry");
  assert.deepEqual(tvHomeView(ctx(ON, { homeLoad: true }), full()).every, { ms: 1000, event: "homeTick" }, "a stale copy on show is read again by the same timer");
});

test("no title has a backdrop: no backdrop node, the rest still valid; nothing at all: still valid", () => {
  const d = full();
  for (const r of d.rows) r.items = r.items.map(({ backdrop, ...rest }) => rest);
  d.fresh = [];
  for (const caps of [ON, null]) {
    const tree = tvHomeView(ctx(caps), d);
    assert.ok(!nodes(tree).some((n) => n.key === "tvBackdrop"));
    assert.deepEqual(check(tree).dropped, []);
  }
  const empty = tvHomeView(ctx(ON), { at: 1, seenAt: 0, hidden: 0, genre: {}, fresh: [], rows: [] });
  assert.deepEqual(check(empty).dropped, []);
});

// ---- through the plugin ----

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
const installed = { "xuper-plugin/kino-plugin-kino-resolver": true };
const main = { name: "main", params: {} };
const mv = (i) => ({ i: String(i), k: "m", tm: 900000 + Number(i), t: `Peli ${i}`, y: 2000, g: gc("Drama"), l: "LE", p: [0, `${i}.jpg`], b: [1, `${i}.jpg`], s: [[0, `m${i}`, "L8"]] });
let dir, seq = 0;
test.before(() => { dir = mkdtempSync(join(tmpdir(), "mv-uitv-")); });
test.after(() => { delete globalThis.kino; rmSync(dir, { recursive: true, force: true }); });

test("tv home through the plugin: the data loads by its timer and the screen draws the focus-driven home, with and without the caps", async () => {
  const titles = range(1, 12).map(mv);
  const rel = release();
  const part = rel.put("base-1-part-00.json.gz.enc", { v: 1, type: "base", base: 1, part: 0, parts: 1, seq: 5, pre: [["https://voe.test/e/", "voe.test", null]], img: ["https://img.test/p/", "https://img.test/b/"], titles }, { titles: titles.length });
  const f = rel.put("home.json.gz.enc", { v: 1, at: 1, rows: [{ r: 1, ids: range(1, 12).map(String) }] }, { at: "2026-12-01T00:00:00Z" });
  rel.setIndex({ schema: 1, cipher: "aes-256-gcm", head: 5, at: "2026-12-01T00:00:00Z", base: { id: 1, seq: 5, parts: [part] }, chunks: [], oldest: 5, home: f });
  const { kino } = createKino(manifest, { fetchImpl: rel.fetchImpl, storageFile: join(dir, `s-${randomBytes(4).toString("hex")}.json`) });
  globalThis.kino = { ...kino, secret: () => key };
  for (let n = 0; n < 100; n++) if ((await step({ key })).done) break;
  const plugin = await import(`../src/plugin.js?tv=${++seq}`);
  const ev = (name, state) => ({ name, state, route: main, device: "tv" });
  let state = (await plugin.screenEvent(ev("open", {}))).state;
  const wait = await plugin.screen({ ...ctx(ON), state, installed, route: main });
  assert.ok(nodes(wait).some((n) => n.key === "tvWaitPoster"), "the design's loading page");
  state = { ...state, ...(await plugin.screenEvent(ev("homeTick", state))).state };
  for (const caps of [ON, null]) {
    const tree = await plugin.screen({ ...ctx(caps), state, installed, route: main });
    const r = check(tree);
    assert.deepEqual(r.dropped, []);
    const all = nodes(tree);
    assert.ok(!all.some((n) => n.focusSlot === "play"));
    assert.ok(all.some((n) => n.key === "tvTop-row"));
    assert.equal(all.find((n) => n.key === "tvLine-m1").text, "Película · 2000 · Drama · Latino · Castellano");
    console.log(`home tv (plugin) ${caps ? "caps on" : "caps off"}: ${countNodes(r.tree)} nodes`);
  }
});

test("the import banner (Descargando catálogo… N %, a bar, N de M títulos) tops the rows of the phone's and the TV's home, with data in or not", async () => {
  const { homeView } = await import("../src/ui/home.js");
  const state = { importing: true, importPct: 42, importTitles: 4200, importTotal: 10000 };
  for (const tree of [tvHomeView(ctx(ON, state), full()), homeView({ device: "phone", state }, full(), { section: "kind.m" }), tvHomeView(ctx(ON, state), null)]) {
    const label = nodes(tree).find((n) => n.key === "importingText");
    assert.equal(label.text, "Descargando catálogo… 42 %");
    assert.equal(label.textEn, "Downloading catalog… 42 %");
    assert.equal(nodes(tree).find((n) => n.key === "importingCount").text, "4.200 de 10.000 títulos");
    assert.deepEqual(check(tree).dropped, []);
  }
  assert.equal(nodes(homeView({ device: "phone", state }, full(), { section: "kind.m" })).find((n) => n.key === "importingHint").text, "Puedes ir viendo el contenido mientras termina de descargarse.");
  assert.ok(!nodes(tvHomeView(ctx(ON, state), full())).some((n) => n.key === "importingHint" || n.key === "importingIcon"), "the TV's is compact");
  assert.ok(!nodes(tvHomeView(ctx(ON, { importing: false }), full())).some((n) => n.key === "importing"));
});

test("on the TV the import banner stays put above the rows: inside them, the focus Kino gives the first card scrolled it off the screen", () => {
  const state = { importing: true, importPct: 42, importTitles: 4200, importTotal: 10000 };
  const tree = tvHomeView(ctx(ON, state), full());
  const scroll = nodes(tree).find((n) => n.key === "tvRows");
  assert.ok(!nodes(scroll).some((n) => n.key === "importing"), "not in the rows that scroll");
  const banner = nodes(tree).find((n) => n.key === "importing");
  assert.ok(banner && banner.positioned && banner.positioned.top !== undefined, "pinned to the screen");
  assert.ok(banner.positioned.top + 150 <= INFO_H, "within the head, clear of the rows");
});

test("every card and Top 10 cell carries focusData with its own ref, kind and id (the play slot works from any of them)", () => {
  const all = nodes(tvHomeView(ctx(ON), full()));
  const withFd = [...cards({ type: "Column", children: all }).filter((c) => c.focusData), ...all.filter((n) => n.key && n.key.startsWith("top-"))];
  assert.ok(withFd.length > 20);
  for (const x of withFd) {
    const f = x.focusData;
    assert.ok(f.ref && f.kind && f.id, "ref, kind, id on " + (x.id || x.key));
    assert.equal(f.ref[0], f.kind === "series" ? "s" : "m");
    assert.equal(f.ref.slice(2), f.id.slice(1));
  }
});

test("the backdrop slot is always there with focusDetails: the first backdrop of any card when the first card has none, none only when nothing has one", () => {
  const d = full();
  d.rows = d.rows.map((r) => (r.id === "seen" ? { ...r, items: [card(30, { kind: "series", nob: true }), card(31, { nob: true })] } : r));
  const slot = (data) => nodes(tvHomeView(ctx(ON), data)).find((n) => n.focusSlot === "backdrop");
  const tree = nodes(tvHomeView(ctx(ON), d));
  assert.equal(tree.find((n) => n.key === "tvTitle").text, "Titulo 30", "the first card is one with no backdrop");
  assert.equal(slot(d).url, "https://img.test/b/1.jpg", "the first backdrop among the cards");
  assert.equal(nodes(tvHomeView(ctx(ON), d)).filter((n) => n.focusSlot === "backdrop").length, 1);
  const bare = { ...d, fresh: [], rows: d.rows.map((r) => ({ ...r, items: r.items.map((c) => ({ ...c, backdrop: undefined })) })) };
  assert.ok(!slot(bare), "no backdrop anywhere: none");
  const onlySlide = { ...bare, fresh: [card(60)] };
  assert.equal(slot(onlySlide).url, "https://img.test/b/60.jpg", "a slide's backdrop when the cards have none");
});

test("with focusDetails no row that drives the slots is a titleRail (its items are no nodes); every card is a focusable titleCard node with focusData; without it Kino's titleRail stays", () => {
  const on = nodes(tvHomeView(ctx(ON), full()));
  assert.equal(on.filter((n) => n.type === "titleRail" || n.type === "titleGrid").length, 0);
  const cs = on.filter((n) => n.type === "titleCard" && !n.key.endsWith("-more")); // «Ver más» opens the row: no focusData
  assert.ok(cs.length >= 30, "cards " + cs.length);
  for (const c of cs) {
    const f = c.focusData;
    assert.ok(f && f.ref && f.kind && f.id && f.title && f.titleEn, "focusData on " + c.key);
    assert.equal(f.ref, c.item.ref);
    assert.ok(c.size);
  }
  const keys = on.map((n) => n.key).filter(Boolean);
  assert.equal(new Set(keys).size, keys.length, "unique keys");
  // «Ver más»: the LAST card of its row's sideways scroll (one press less on a remote), never a button in the row's heading
  const scrolls = on.filter((n) => n.type === "SingleChildScrollView" && n.key && n.key.endsWith("-row"));
  const withMore = scrolls.filter((r) => { const last = r.children[r.children.length - 1]; return last.key.endsWith("-more") && last.onTap.go.browse.ref; });
  assert.ok(withMore.length >= 1, "Ver más at the end of a row");
  assert.ok(!on.some((n) => n.type === "TextButton" && n.key && n.key.endsWith("-more")), "no Ver todo button in a heading");
  for (const r of scrolls) { const last = r.children[r.children.length - 1];
    if (last.key.endsWith("-more") && last.type !== "Column" && last.item) assert.match(last.item.backdrop, /\/assets\/more-backdrop\.png$/, "Ver más: a titleCard with its own art, shaped like its neighbours"); }
  const off = nodes(tvHomeView(ctx(null), full()));
  assert.ok(off.filter((n) => n.type === "titleRail").length >= 5 && !off.some((n) => n.type === "titleCard"));
});

test("a full set of rows on the TV with focusDetails stays within Kino's limits (600 nodes, depth, 24 animated)", () => {
  const d = full();
  d.rows = [...d.rows, ...range(1, 8).map((n) => row("cat." + (n + 10), "Fila " + n, range(200 + n * 20, 211 + n * 20).map((i) => card(i)), "browse:g:a:" + (n + 10)))];
  const tree = tvHomeView(ctx(ON), d);
  const r = check(tree);
  assert.deepEqual(r.dropped, []);
  assert.ok(countNodes(r.tree) <= 600, "nodes " + countNodes(r.tree));
  assert.ok(nodes(tree).filter((n) => n.animate).length <= 24);
  assert.ok(depth(tree) <= 8, "depth " + depth(tree));
  console.log("tv home, focusDetails, 14 rows:", countNodes(r.tree), "nodes, depth", depth(tree));
});

test("TV: the lead title's logo replaces the text only where no slot drives the title (without focusDetails); with the slots the title stays text", () => {
  const LOGO_URL = "https://image.tmdb.org/t/p/w500/l.png";
  const d = { ...full(), logo: { m1: LOGO_URL, s30: LOGO_URL } };
  const off = nodes(tvHomeView(ctx(null), d));
  const logo = off.find((n) => n.key === "tvLogo");
  assert.ok(logo && logo.url === LOGO_URL && logo.h === 120 && logo.fit === "contain");
  assert.ok(!off.some((n) => n.key === "tvTitle"));
  const on = nodes(tvHomeView(ctx(ON), d));
  assert.ok(!on.some((n) => n.key === "tvLogo") && on.some((n) => n.key === "tvTitle" && n.focusSlot === "title"));
  assert.deepEqual(check(tvHomeView(ctx(null), d)).dropped, []);
});

test("focusLogo: a logo slot Image in the head and focusData.logo on each card that has one; the title text slot stays; without the cap nothing changes", () => {
  const L = (i) => `https://image.tmdb.org/t/p/w500/l${i}.png`;
  const d = { ...full(), logo: { m1: L(1), s30: L(30), m51: L(51) } };
  const withCap = (caps) => ({ device: "tv", state: {}, caps, insets: ZERO });
  const FL = [...ON, "focusLogo"];
  const tree = tvHomeView(withCap(FL), d);
  const all = nodes(tree);
  const slot = all.filter((n) => n.focusSlot === "logo");
  assert.equal(slot.length, 1);
  assert.equal(slot[0].type, "Image");
  assert.equal(slot[0].url, L(30), "the first card's logo (Seguir viendo's)");
  assert.ok(slot[0].h === 120 && slot[0].fit === "contain");
  assert.equal(all.filter((n) => n.focusSlot === "title").length, 1, "the title slot stays");
  const logos = [...all.filter((n) => n.type === "titleCard"), ...all.filter((n) => n.key && n.key.startsWith("top-"))].filter((n) => n.focusData && n.focusData.logo);
  assert.ok(logos.length >= 3 && logos.every((n) => /^https:\/\/image\.tmdb\.org\/t\/p\/w500\//.test(n.focusData.logo)));
  assert.ok(!all.filter((n) => n.focusData && !d.logo[n.focusData.id]).some((n) => n.focusData.logo), "none for a title without one");
  assert.deepEqual(check(tree).dropped, [], "valid with the synced checker");
  assert.ok(JSON.stringify(check(tree).tree).includes("focusSlot") && JSON.stringify(check(tree).tree).includes('"logo"'));
  // without the cap: today's slots, no logo anywhere
  const plain = nodes(tvHomeView(withCap(ON), d));
  assert.ok(!plain.some((n) => n.focusSlot === "logo" || (n.focusData && n.focusData.logo)));
  // no logo for any card: no slot
  assert.ok(!nodes(tvHomeView(withCap(FL), full())).some((n) => n.focusSlot === "logo"));
});

// Kino puts the focus back on the key `onTap.ui` recorded: without it, Back from a title lands on the first card of the Top 10.
test("on the TV every card and tile of the rows records its own key before its go", () => {
  for (const caps of [ON, ["focusDetails"]]) {
    const tree = tvHomeView(ctx(caps), full());
    const list = nodes(tree).find((n) => n.key === "tvRows");
    const go = nodes(list).filter((n) => n.type === "titleCard" || (n.onTap && n.onTap.go));
    for (const part of [/^rail-.*-more$/, /^rail-(?!.*-more$)/, /^top-/, /^mood-/]) assert.ok(go.some((n) => part.test(n.key)), String(part));
    for (const n of go) assert.deepEqual([n.onTap && n.onTap.ui, !!(n.onTap && n.onTap.go)], [[{ focus: n.key }], true], n.key);
    const one = go.find((n) => n.type === "titleCard" && !n.key.endsWith("-more"));
    assert.deepEqual(one.onTap.go, { title: { ref: one.item.ref, kind: one.item.kind, id: one.item.id, title: one.item.title } });
    const r = check(tree);
    assert.deepEqual(r.dropped, []);
    assert.ok(countNodes(r.tree) <= 560, "nodes " + countNodes(r.tree));
  }
});
