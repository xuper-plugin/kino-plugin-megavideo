// P1: the UI shell (capability detection, wordmark, the Cine frame on phone and TV, with and without Kino's immersive) and the
// routing of the screen: the resolver gate and the catalog gate keep std's views, the catalog screens go through the shell.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import { createKino } from "../sdk/kino-shim.mjs";
import { checkScreenTree } from "../sdk/screen.mjs";
import { key, release } from "./helpers.mjs";
import { caps } from "../src/ui/caps.js";
import { wordmark } from "../src/ui/brand.js";
import { LOGO } from "../src/logo.js";
import { shell, navSection, SECTIONS } from "../src/ui/shell.js";
import { menuView } from "../src/ui/menu.js";
import { screen, screenEvent } from "../src/plugin.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(readFileSync(join(root, "kino-plugin.json"), "utf8"));
const RESOLVER = "xuper-plugin/kino-plugin-kino-resolver";
const installed = { [RESOLVER]: true };

const nodes = (t, out = []) => {
  if (Array.isArray(t)) { for (const x of t) nodes(x, out); return out; }
  if (!t || typeof t !== "object") return out;
  if (typeof t.type === "string") out.push(t);
  for (const v of Object.values(t)) if (v && typeof v === "object") nodes(v, out);
  return out;
};
const isClose = (n) => n.onPressed === "close_screen" || (n.onPressed && n.onPressed.go && n.onPressed.go.close === true);
const INSETS = { top: 37, bottom: 24, left: 0, right: 12 };
const BODY = { type: "Text", key: "b", text: "cuerpo" };
const phoneCtx = (on) => ({ device: "phone", ...(on ? { caps: ["immersive", "focusDetails"], insets: INSETS } : {}) });
const tvCtx = (on) => ({ device: "tv", ...(on ? { caps: ["immersive", "focusDetails"], insets: { top: 0, bottom: 0, left: 0, right: 0 } } : {}) });
const pos = (n) => (n.positioned && n.positioned.compact ? n.positioned.compact : n.positioned);

test("caps: a Kino without them is all false and zeros", () => {
  assert.deepEqual(caps({}), { immersive: false, focusDetails: false, searchHere: false, focusLogo: false, steadyTimers: false, lifecycle: false, insets: { top: 0, bottom: 0, left: 0, right: 0 } });
  assert.deepEqual(caps(undefined).insets, { top: 0, bottom: 0, left: 0, right: 0 });
  assert.equal(caps({ caps: "immersive" }).immersive, false);
});

test("caps: reads the names and the insets (whole dp, never negative)", () => {
  assert.deepEqual(caps({ caps: ["immersive"], insets: { top: 37, bottom: 24, left: 0, right: 0 } }),
    { immersive: true, focusDetails: false, searchHere: false, focusLogo: false, steadyTimers: false, lifecycle: false, insets: { top: 37, bottom: 24, left: 0, right: 0 } });
  const c = caps({ caps: ["focusDetails", "other"], insets: { top: 36.6, bottom: -4, left: "x", right: 8 } });
  assert.equal(c.focusDetails, true);
  assert.equal(c.immersive, false);
  assert.deepEqual(c.insets, { top: 37, bottom: 0, left: 0, right: 8 });
});

test("wordmark: a small png data address, always the same", () => {
  const w = wordmark();
  assert.match(w, /^data:image\/png;base64,/);
  assert.ok(w.length <= 20000, "at most 20 000 chars");
  assert.equal(wordmark(), w);
});

test("navSection: the nav events and nothing else", () => {
  for (const s of ["home", "explore", "menu", "seen", "cat.1", "cat.5", "kind.m", "kind.s"]) assert.equal(navSection("nav." + s), s);
  for (const n of ["nav.", "nav.kind.x", "nav.cat.", "tab", "nav.home.x", undefined, 7]) assert.equal(navSection(n), null);
});

test("the menu lists the destinations the owner asked for", () => {
  assert.deepEqual(SECTIONS.map((s) => s.id), ["home", "kind.m", "kind.s", "cat.1", "cat.2", "cat.3", "cat.4", "cat.5", "explore", "seen"]);
});

for (const device of ["phone", "tv"]) {
  for (const on of [true, false]) {
    test(`shell ${device}, caps ${on ? "on" : "off"}: a valid tree with no drops`, () => {
      const ctx = device === "phone" ? phoneCtx(on) : tvCtx(on);
      const tree = shell(ctx, { section: "home", body: BODY });
      const r = checkScreenTree(tree, "es", undefined, { apiVersion: 35 });
      assert.deepEqual(r.dropped, []);
      assert.ok(r.tree && r.tree.type === "scaffold");
      assert.ok(nodes(tree).some((n) => n.key === "b"), "the body is in");
    });
  }
}

test("phone immersive: Kino's bar and Close are Kino's, the pill and Search clear the insets", () => {
  const tree = shell(phoneCtx(true), { section: "home", body: BODY });
  assert.equal(tree.immersive, true);
  assert.ok(!tree.appBar, "no AppBar");
  const all = nodes(tree);
  assert.ok(!all.some(isClose), "no Close of ours");
  assert.ok(!all.some((n) => n.type === "AppBar"));
  const pill = all.find((n) => n.key === "menuPill");
  assert.ok(pill, "the menu pill");
  assert.equal(pill.onTap, "nav.menu");
  assert.ok(pos(pill).top >= INSETS.top + 8);
  assert.ok(pos(pill).left >= INSETS.left + 8);
  assert.ok(nodes(pill).some((n) => n.type === "Image" && n.url === wordmark()), "the wordmark is in the pill");
  const holder = all.find((n) => n.key === "searchHolder");
  assert.ok(holder && nodes(holder).some((n) => n.key === "searchButton" && n.onPressed.go.searchScreen === true), "Search");
  assert.ok(pos(holder).right >= INSETS.right + 56, "left of Kino's Close");
  assert.ok(pos(holder).top >= INSETS.top + 8);
});

test("phone without immersive: one merged bar with the wordmark, a menu button and Search", () => {
  const tree = shell(phoneCtx(false), { section: "home", body: BODY });
  assert.ok(!tree.immersive);
  assert.equal(tree.appBar.type, "AppBar");
  assert.equal(tree.appBar.mergeWithKinoBar, true);
  assert.ok(tree.appBar.leading && tree.appBar.leading.onPressed.go.close, "a leading that really exits");
  const inBar = nodes(tree.appBar);
  assert.ok(inBar.some((n) => n.type === "Image" && n.url === wordmark()));
  assert.ok(inBar.some((n) => n.key === "menuButton" && n.onPressed === "nav.menu"));
  assert.ok(inBar.some((n) => n.key === "searchButton" && n.onPressed.go.searchScreen === true));
});

test("tv: a top text nav (the active section marked), Search and Más; immersive only with the cap", () => {
  const on = shell(tvCtx(true), { section: "kind.s", body: BODY });
  assert.equal(on.immersive, true);
  const off = shell(tvCtx(false), { section: "kind.s", body: BODY });
  assert.ok(!off.immersive);
  for (const tree of [on, off]) {
    const all = nodes(tree);
    const nav = all.filter((n) => n.type === "IconButton" && n.key && n.key.startsWith("nav-"));
    const tabs = all.find((n) => n.type === "tabs");
    assert.equal(tabs.onChange, "nav");
    assert.deepEqual(tabs.tabs.map((t) => t.value), ["home", "kind.m", "kind.s", "cat.1", "cat.2", "explore", "menu"]);
    assert.equal(tabs.value, "kind.s");
    assert.ok(nav.some((n) => n.key === "nav-refresh"));
    assert.ok(nav.some((n) => n.onPressed && n.onPressed.go && n.onPressed.go.searchScreen), "Buscar");
    assert.ok(!all.some(isClose), "Kino's Close, not ours");
  }
});

test("tv immersive: a top scrim sits under the body (the head stays clear) and before the nav, the SDK drops nothing", () => {
  const tree = shell({ ...tvCtx(true), insets: { top: 20, bottom: 0, left: 0, right: 0 } }, { section: "home", body: BODY });
  const kids = tree.body.children.map((n) => n.key);
  assert.ok(kids.indexOf("tvScrimTop") >= 0 && kids.indexOf("tvScrimTop") < kids.indexOf("cineBody") && kids.indexOf("cineBody") < kids.indexOf("tvNav"), kids.join());
  const r = checkScreenTree(tree, "es", undefined, { apiVersion: 35 });
  assert.deepEqual(r.dropped, []);
  assert.ok(flat(r.tree).length <= 600);
  assert.ok(!nodes(shell(phoneCtx(true), { body: BODY })).some((n) => n.key === "tvScrimTop"), "phone unchanged");
});

test("shell keeps what the caller adds to the root (timers, onBack)", () => {
  const every = { ms: 1500, event: "tick" };
  const tree = shell(phoneCtx(true), { section: "home", body: BODY, root: { every } });
  assert.deepEqual(tree.every, every);
});

// ---- routing in the plugin ----

const PRE = [["https://voe.test/e/", "voe.test", null]];
const IMG = ["https://img.test/p/"];
const movie = (n) => ({ i: String(n), k: "m", t: `Peli ${n}`, y: 2000, g: [15], p: [0, `${n}.jpg`], s: [[0, `m${n}`, "L8"]] });
const serie = (n) => ({ i: String(n), k: "s", t: `Serie ${n}`, y: 2010, g: [15], p: [0, `${n}.jpg`], e: [[1, 1, [[0, `s${n}`, "L8"]]]] });
let dir;
test.before(() => { dir = mkdtempSync(join(tmpdir(), "mv-ui-")); });
test.after(() => { delete globalThis.kino; rmSync(dir, { recursive: true, force: true }); });
function fresh() {
  const rel = release();
  const titles = [...Array.from({ length: 9 }, (_, n) => movie(n + 1)), serie(10), serie(11)];
  const part = rel.put("base-1-part-00.json.gz.enc", { v: 1, type: "base", base: 1, part: 0, parts: 1, seq: 5, pre: PRE, img: IMG, titles }, { titles: titles.length });
  rel.setIndex({ schema: 1, cipher: "aes-256-gcm", head: 5, at: "2026-12-01T00:00:00Z", base: { id: 1, seq: 5, parts: [part] }, chunks: [], oldest: 5 });
  const { kino } = createKino(manifest, { fetchImpl: rel.fetchImpl, storageFile: join(dir, `s-${randomBytes(4).toString("hex")}.json`) });
  globalThis.kino = { ...kino, secret: () => key };
}
const main = { name: "main", params: {} };
async function ready(extra = {}) {
  fresh();
  let state = (await screenEvent({ name: "open", state: {}, route: main, device: "phone" })).state;
  for (let n = 0; n < 200 && state.syncing; n++) state = { ...state, ...(await screenEvent({ name: "syncTick", state, route: main, device: "phone" })).state };
  assert.ok(!state.syncing);
  return { ...state, ...extra };
}

test("routing: the resolver gate and settings stay std's; the catalog goes through the shell", async () => {
  const state = await ready();
  const gate = await screen({ state, ...phoneCtx(true), installed: { [RESOLVER]: false }, route: main });
  assert.ok(!gate.immersive, "the resolver gate is std's");
  assert.ok(nodes(gate).some((n) => n.onPressed && n.onPressed.go && n.onPressed.go.installPlugin));
  const settings = await screen({ state, ...phoneCtx(true), installed, route: { name: "settings", params: {} } });
  assert.ok(!settings.immersive && !nodes(settings).some((n) => n.key === "menuPill"));
  const home = await screen({ state, ...phoneCtx(true), installed, route: main });
  assert.equal(home.immersive, true);
  assert.ok(nodes(home).some((n) => n.key === "menuPill"));
  assert.deepEqual(checkScreenTree(home, "es", undefined, { apiVersion: 35 }).dropped, []);
});

test("routing: without the caps the catalog screen is the merged-bar layout, and the body's timer survives", async () => {
  const state = await ready({ section: "kind.m", homeLoad: true });
  const tree = await screen({ state, ...phoneCtx(false), installed, route: main });
  assert.ok(!tree.immersive);
  assert.equal(tree.appBar.mergeWithKinoBar, true);
  assert.equal(tree.every && tree.every.event, "homeTick", "the section's load timer");
});

test("routing: the catalog gate keeps its own bar and no shell", async () => {
  fresh();
  const tree = await screen({ state: { ready: true, syncing: true, progress: 0.4 }, ...phoneCtx(true), installed, route: main });
  assert.ok(!tree.immersive);
  assert.ok(nodes(tree).some((n) => n.type === "LinearProgressIndicator"));
});

test("nav events set the section; the menu section lists the destinations", async () => {
  const state = await ready();
  const k = await screenEvent({ name: "nav.kind.s", state, route: main, device: "phone" });
  assert.equal(k.state.section, "kind.s");
  assert.equal(typeof k.state.homeLoad, "boolean", "the section's data is the home's, loaded by its timer");
  const m = await screenEvent({ name: "nav.menu", state, route: main, device: "phone" });
  assert.equal(m.state.section, "menu");
  const menu = await screen({ state: { ...state, ...m.state }, ...phoneCtx(true), installed, route: main });
  const ev = nodes(menu).map((n) => n.onPressed || n.onTap).filter((e) => typeof e === "string");
  for (const s of SECTIONS) assert.ok(ev.includes("nav." + s.id), s.id);
  const x = await screenEvent({ name: "nav.explore", state, route: main, device: "phone" });
  assert.deepEqual(x.route, { push: "explore" });
});

// ---- review fixes of P1 ----

const flat = (t, out = []) => { if (Array.isArray(t)) { for (const x of t) flat(x, out); return out; } if (!t || typeof t !== "object") return out; if (typeof t.type === "string") out.push(t); for (const v of Object.values(t)) if (v && typeof v === "object") flat(v, out); return out; };

test("the pill's padding is read by Kino (start / end), not dropped as left / right", () => {
  const tree = shell(phoneCtx(true), { section: "home", body: BODY });
  const r = checkScreenTree(tree, "es", undefined, { apiVersion: 35 });
  assert.deepEqual(r.dropped, []);
  const pill = flat(r.tree).find((n) => n.key === "menuPill");
  assert.deepEqual(pill.style.padding, { top: 0, end: 8, bottom: 0, start: 12 });
});

test("immersive phone: the body clears the bottom and side insets, not only the top", () => {
  const tree = shell(phoneCtx(true), { section: "home", body: BODY });
  const r = checkScreenTree(tree, "es", undefined, { apiVersion: 35 });
  const content = flat(r.tree).find((n) => n.key === "cineContent");
  assert.ok(content.style.padding.bottom >= INSETS.bottom, "bottom");
  assert.ok(content.style.padding.end >= INSETS.right, "right");
  const tv = checkScreenTree(shell(tvCtx(true), { section: "home", body: BODY }), "es", undefined, { apiVersion: 35 });
  assert.ok(!flat(tv.tree).find((n) => n.key === "cineContent").style.padding || flat(tv.tree).find((n) => n.key === "cineContent").style.padding.bottom === 0, "no inset on a TV");
});

test("degraded phone: the leading is the back arrow and Settings is reachable", () => {
  const tree = shell(phoneCtx(false), { section: "home", body: BODY });
  assert.equal(tree.appBar.leading.icon, "arrow_back");
  assert.deepEqual(tree.appBar.leading.onPressed, { go: { close: true } });
  assert.ok(nodes(tree.appBar).some((n) => n.key === "settingsButton" && n.onPressed === "openSettings"));
});

test("the menu has Ajustes, and its event opens the settings route", async () => {
  const menu = nodes(menuView(phoneCtx(true)));
  const settings = menu.find((n) => n.key === "menu-settings");
  assert.ok(settings && settings.onTap === "openSettings");
  assert.ok(!SECTIONS.some((s) => s.id === "settings"), "not a section");
  const state = await ready();
  const o = await screenEvent({ name: "openSettings", state, route: main, device: "phone" });
  assert.deepEqual(o.route, { push: "settings" });
});

test("the section screens carry no std tab bar of their own", async () => {
  const state = await ready({ section: "kind.m" });
  const tree = await screen({ state, ...phoneCtx(true), installed, route: main });
  assert.ok(!nodes(tree).some((n) => n.type === "TabBar" || n.key === "tabsRow"));
});

test("the brand: only the MEGAVIDEO wordmark (24 dp in the pill, 32 in the bar and the TV nav), no logo icon; the pill stays in the top band", () => {
  const pill = nodes(shell(phoneCtx(true), { section: "home", body: BODY })).find((n) => n.key === "menuPill");
  assert.equal(pill.h, 48);
  assert.equal(pill.children[0].url, wordmark());
  assert.equal(pill.children[0].h, 24);
  const holder = nodes(shell(phoneCtx(true), { section: "home", body: BODY })).find((n) => n.key === "searchHolder");
  assert.equal(pos(holder).top, pos(pill).top, "Search on the pill's line");
  const bar = nodes(shell(phoneCtx(false), { section: "home", body: BODY }).appBar.title);
  assert.ok(bar.length === 1 && bar[0].url === wordmark() && bar[0].h === 32);
  const tv = nodes(shell(tvCtx(true), { section: "home", body: BODY }));
  assert.ok(tv.some((n) => n.key === "tvWordmark" && n.h === 32));
  for (const t of [shell(phoneCtx(true), { body: BODY }), shell(phoneCtx(false), { body: BODY }), shell(tvCtx(true), { body: BODY }), shell(tvCtx(false), { body: BODY })]) {
    assert.ok(!nodes(t).some((n) => n.url === LOGO), "no logo icon");
    assert.deepEqual(checkScreenTree(t, "es", undefined, { apiVersion: 35 }).dropped, []);
  }
});

test("Search: with the searchHere capability it is go.search with an empty q (Kino's search narrowed to MegaVideo); without it, Kino's plain search screen", () => {
  const SEARCH_HERE = { go: { search: { q: "" } } };
  const plain = { go: { searchScreen: true } };
  const found = (tree, goal) => nodes(tree).filter((n) => (n.key === "searchButton" || n.key === "nav-search") && n.onPressed && JSON.stringify(n.onPressed) === JSON.stringify(goal));
  assert.equal(caps({ caps: ["searchHere"] }).searchHere, true);
  assert.equal(caps({ caps: ["immersive"] }).searchHere, false);
  for (const [label, ctx] of [["phone immersive", phoneCtx(true)], ["phone degraded", phoneCtx(false)], ["tv immersive", tvCtx(true)], ["tv degraded", tvCtx(false)]]) {
    const on = shell({ ...ctx, caps: [...(ctx.caps || []), "searchHere"] }, { section: "home", body: BODY });
    assert.equal(found(on, SEARCH_HERE).length, 1, label + ": searchHere");
    assert.equal(found(on, plain).length, 0, label);
    const off = shell(ctx, { section: "home", body: BODY });
    assert.equal(found(off, plain).length, 1, label + ": an older Kino");
    assert.equal(found(off, SEARCH_HERE).length, 0, label);
    assert.deepEqual(checkScreenTree(off, "es", undefined, { apiVersion: 35 }).dropped, [], label);
    assert.deepEqual(checkScreenTree(on, "es", undefined, { apiVersion: 35 }).dropped, [], label);
  }
});
