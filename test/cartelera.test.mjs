// "La cartelera": the file and its thresholds, the phone Inicio's order, hero, day pills, badge, hidden titles, the fallback, the limits.
import { test } from "node:test";
import assert from "node:assert/strict";
import { gzipSync, gunzipSync } from "node:zlib";
import { checkScreenTree, countNodes } from "../sdk/screen.mjs";

const store = new Map();
let file = null, hits = [];
globalThis.kino = {
  fetch: async (u) => { hits.push(u); if (/cartelera/.test(u) && file) return { ok: true, base64: () => gzipSync(JSON.stringify(file)).toString("base64") }; return { ok: false, status: 404 }; },
  crypto: { gunzip: (b) => gunzipSync(Buffer.from(b, "base64")).toString("utf8") },
  log() {}, storage: { get: (k) => store.get(k) ?? null, set: (k, v) => store.set(k, v) }, config: { get: () => null },
};
const { cleanCartelera, readCartelera, ensureCartelera, carteleraStale, clearCartelera, CARTELERA_URL } = await import("../src/data/cartelera.js");
const { preItem } = await import("../src/data/home.js");
const { dayLabel } = await import("../src/ui/cartelera.js");
const { homeView } = await import("../src/ui/home.js");
const { menuView } = await import("../src/ui/menu.js");
const { sectionTree, clearTreeCache } = await import("../src/ui/section.js");
const { rawOf } = await import("../src/catalog/release.js");
const { screenEvent } = await import("../src/plugin.js");

const P = "https://image.tmdb.org/t/p/";
const card = (i, o = {}) => ({ id: "m" + i, ref: "m:" + i, title: "Titulo " + i, kind: "movie", year: "2026", poster: P + "w342/" + i + ".jpg", backdrop: P + "w780/" + i + ".jpg", ids: { tmdb: i }, ...o });
const cards = (from, n, o) => Array.from({ length: n }, (_, i) => card(from + i, o));
const day = (ago) => new Date(Date.now() - 5 * 3600e3 - ago * 86400e3).toISOString().slice(0, 10);
const ROWS = ["anime", "episodes", "netflix", "hbo", "apple", "kdramas", "cine", "best", "miedo", "familia"];
const WIDE = ["anime", "netflix", "hbo", "apple", "familia"];
const full = () => ({ v: 1, at: 1,
  hero: [1, 2, 3, 4, 5].map((i) => ({ card: card(i), tag: "ESTRENO DE LA SEMANA", tagEn: "NEW THIS WEEK", line: "Acción · 2026", lineEn: "Action · 2026" })),
  top10: cards(100, 10),
  dates: Array.from({ length: 7 }, (_, d) => ({ day: day(d), items: cards(200 + 20 * d, 12, d === 0 ? { badge: "T2 · E5" } : {}) })),
  rows: ROWS.map((id, r) => ({ id, title: "Fila " + id, titleEn: "Row " + id, wide: WIDE.includes(id), items: cards(1000 + 40 * r, 30, id === "episodes" ? { badge: "T1 · E3" } : {}) })) });
const row = (id) => ({ id, title: id, titleEn: id, items: cards(30000, 20) });
const home = () => ({ at: 1, genre: {}, fresh: [], rows: ["seen", "home.1", "home.4", "home.5", "recent", "cat.1", "cat.2", "cat.3", "cat.4", "cat.5"].map(row) });
const ctx = (state = {}, on = true) => ({ device: "phone", state, ...(on ? { caps: ["immersive"], insets: { top: 37, bottom: 24, left: 0, right: 0 } } : {}) });
const nodes = (t, out = []) => {
  if (Array.isArray(t)) { for (const x of t) nodes(x, out); return out; }
  if (!t || typeof t !== "object") return out;
  if (typeof t.type === "string") out.push(t);
  for (const v of Object.values(t)) if (v && typeof v === "object") nodes(v, out);
  return out;
};
const find = (t, key) => nodes(t).find((n) => n.key === key);
const depth = (n) => (n && typeof n === "object" ? Math.max(0, ...Object.values(n).map(depth)) + (typeof n.type === "string" ? 1 : 0) : 0);
/** Valid with nothing dropped, within the limits and on Kino's scales. */
const valid = (tree, label) => {
  const r = checkScreenTree(tree, "es", undefined, { apiVersion: 35 });
  assert.deepEqual(r.dropped, [], label);
  assert.ok(countNodes(r.tree) <= 560, "nodes " + countNodes(r.tree));
  assert.ok(depth(tree) <= 10, "depth " + depth(tree));
  const SIZES = [16, 24, 32, 40, 48, 64, 80, 96, 120, 160, 200, 240, 320, 400, 480, 560, 640], SPACES = [0, 4, 8, 12, 16, 24, 32, 48];
  for (const n of nodes(tree)) {
    if (n.type === "Image") assert.ok(n.aspect || n.h, "aspect or h: " + n.key);
    for (const k of ["w", "h"]) if (n[k] !== undefined && n.type !== "Spacer") assert.ok(SIZES.includes(n[k]), n.key + "." + k + " " + n[k]);
    if (n.gap !== undefined) assert.ok(SPACES.includes(n.gap), n.key + " gap");
    const pad = typeof n.padding === "number" ? [n.padding] : Object.values(n.padding || {});
    for (const v of pad) assert.ok(typeof v !== "number" || SPACES.includes(v), n.key + " padding " + v);
  }
  console.log(`${label}: ${countNodes(r.tree)} nodes, depth ${depth(tree)}`);
};
const reset = () => { store.clear(); clearCartelera(); clearTreeCache(); file = null; hits = []; };
const load = async (d = full()) => { reset(); file = d; await ensureCartelera(); };
const order = (t) => find(t, "home-scroll").items.map((n) => n.key);

test("cleaning and thresholds: bad cards, a short Top 10, short days and short rows go; a short hero drops the file", () => {
  const d = full();
  d.hero[0].card = { id: "x" };
  d.top10 = d.top10.slice(0, 9);
  d.dates[1].items = cards(1, 2);
  d.dates[2].day = "ayer";
  d.rows[0].items = cards(1, 5);
  d.rows[1].items = [...cards(1, 6), card(7, { poster: "" })];
  d.rows[2].id = "no vale";
  const m = cleanCartelera(d);
  assert.equal(m.hero.length, 4);
  assert.deepEqual(m.top10, []);
  assert.equal(m.dates.length, 5);
  assert.deepEqual(m.rows.map((r) => r.id), ROWS.filter((id) => id !== "anime" && id !== "netflix"));
  assert.equal(m.rows[0].items.length, 6);
  d.hero = d.hero.slice(0, 3);
  assert.equal(cleanCartelera(d), null);
  assert.equal(cleanCartelera({ v: 2 }), null);
});

test("the file: raw copy, kept in storage, stale after 6 h, a failed read leaves the copy, a title opens from it", async () => {
  reset();
  assert.ok(rawOf(CARTELERA_URL));
  assert.equal(await ensureCartelera(), null);
  assert.equal(carteleraStale(), true);
  file = full();
  assert.equal((await ensureCartelera()).hero.length, 5);
  assert.equal(carteleraStale(), false);
  assert.equal(carteleraStale(Date.now() + 7 * 3600e3), true);
  clearCartelera(); file = null; hits = [];
  assert.equal(readCartelera().rows.length, 10, "the stored copy, no network");
  assert.equal(hits.length, 0);
  assert.equal(preItem("m:1000").title, "Titulo 1000");
  assert.equal(preItem("m:999999"), null);
});

test("the screen's order, within the limits with everything full", async () => {
  await load();
  const state = { carTried: true, importing: true, importPct: 23 };
  const t = homeView(ctx(state), home());
  assert.deepEqual(order(t), ["carHero", "carNotes", "carSeen", "carTopT", "carTopRow", "carDatesT", "carPills", "carDate-row",
    ...ROWS.flatMap((id) => ["carRowT-" + id, `car-${id}-row`]), "homeRows", "homeEnd"]);
  assert.deepEqual(find(t, "carNotes").children.map((n) => n.key), ["importing", "home-pin"]);
  assert.equal(find(t, "importingText").text, "Descargando catálogo… 23 %");
  // the categories that no row of the file already is: not Anime (1) nor Doramas (2)
  assert.deepEqual(find(t, "homeRows").children.map((n) => n.key), ["moods", "rail-cat_3", "rail-cat_4", "rail-cat_5"]);
  assert.ok(!find(t, "menuPill") && !find(t, "refreshButton"));
  assert.equal(find(t, "menuButton").onPressed, "nav.menu");
  valid(t, "immersive");
  valid(homeView(ctx(state, false), home()), "Kino's bar");
  assert.ok(find(homeView(ctx(state, false), home()), "menuButton"));
  valid(homeView(ctx({ carTried: true }), null), "loading");
  valid(homeView(ctx({ carTried: true, homeFailed: true }), null), "failed");
  assert.ok(find(menuView(ctx()), "menu-refresh"));
  assert.equal(find(menuView({ device: "tv" }), "menu-refresh").onTap, "refreshCatalog", "the TV's Inicio has no Reload of its own");
});

test("hero: a page a title with its own dots, the button plays and the poster opens", async () => {
  await load();
  const t = homeView(ctx({ carTried: true }), home());
  assert.equal(find(t, "carPages5").autoPlayMs, 6000);
  assert.equal(find(t, "carPages5").viewportFraction, undefined);
  const dots = [1, 2, 3, 4, 5].map((i) => find(t, "carDots-m" + i).url);
  assert.equal(new Set(dots).size, 5);
  assert.equal(find(t, "carTag-m1").text, "ESTRENO DE LA SEMANA");
  assert.equal(find(t, "carTag-m1").textEn, "NEW THIS WEEK");
  assert.equal(find(t, "carWatch-m1").onPressed.go.play.ref, "m:1");
  for (const n of nodes(t)) if (n.type === "Image") assert.equal(n.onTap, undefined, "Kino takes no press on an Image: " + n.key);
  assert.equal(find(t, "carSlide-m1").onTap.go.title.ref, "m:1");
  // Top 10: the number's picture is the cell (the first 172 wide), the poster 112 x 168 over it
  assert.equal(find(t, "carTopN-m100").aspect, "172:200");
  assert.equal(find(t, "carTopN-m101").aspect, "184:200");
  assert.deepEqual(find(t, "carTopP-m101").positioned, { top: 8, left: 72, width: 112, height: 168 });
  assert.equal(find(t, "carTop-m109").children[0].aspect, "248:200");
});

test("day pills: the newest by default, another when picked, an unknown one falls back; the badge in both languages", async () => {
  await load();
  const on = (state) => {
    const t = homeView(ctx({ carTried: true, ...state }), home());
    return [find(t, "carPills").children.filter((p) => p.background === "primary").map((p) => p.onTap), nodes(find(t, "carDate-row")).find((n) => n.onTap).onTap.go.title.id];
  };
  assert.deepEqual(on({}), [["carDay." + day(0)], "m200"]);
  assert.deepEqual(on({ carDay: day(2) }), [["carDay." + day(2)], "m240"]);
  assert.deepEqual(on({ carDay: "2000-01-01" }), [["carDay." + day(0)], "m200"]);
  assert.deepEqual((await screenEvent({ name: "carDay." + day(1), state: {} })).state, { carDay: day(1) });
  const t = homeView(ctx({ carTried: true }), home());
  assert.deepEqual([find(t, "carDate-m200-bt").text, find(t, "carDate-m200-bt").textEn], ["T2 · E5", "S2 · E5"]);
  assert.deepEqual(find(t, "carPills").children.slice(0, 2).map((p) => p.children[0].textEn), ["Today", "Yesterday"]);
  assert.deepEqual(dayLabel("2026-12-24", Date.parse("2026-12-26T12:00:00Z")), ["Jueves", "Thursday"]);
  assert.deepEqual(dayLabel("2026-12-26", Date.parse("2026-12-27T03:00:00Z")), ["Hoy", "Today"], "Bogotá's date");
});

test("hidden titles do not show", async () => {
  await load();
  const now = Date.now();
  store.set("noCopy", JSON.stringify([1, 100, 200, 1000].map((i) => [String(i), now])));
  const t = homeView(ctx({ carTried: true }), home());
  for (const key of ["carSlide-m1", "carTop-m100", "carDate-m200", "car-anime-m1000"]) assert.ok(!find(t, key), key);
  assert.ok(find(t, "carPages4") && find(t, "carTop-m101"));
  assert.equal(find(t, "carTopN-m101").alt, "1", "numbered again");
});

test("without the file Inicio is the same design from the rows; the tick asks for it once, on the TV too", async () => {
  reset();
  const t = homeView(ctx(), home());
  assert.ok(find(t, "carHero") && !find(t, "menuPill"));
  assert.equal(t.every.event, "homeTick");
  assert.equal(homeView(ctx({ carTried: true }), home()).every.event, "homeFileRetry", "asked and failed: again in a few minutes");
  assert.equal(sectionTree(ctx(), home(), "home").every.event, "homeTick", "asks");
  clearTreeCache();
  assert.equal(sectionTree({ ...ctx(), device: "tv" }, home(), "home").every.event, "homeTick", "the TV asks too");
  file = full(); await ensureCartelera(); clearTreeCache();
  const got = sectionTree(ctx({ carTried: true }), home(), "home");
  assert.ok(find(got, "carDatesT") && !got.every);
  reset();
  const out = await screenEvent({ name: "homeTick", state: {} });
  assert.equal(out.state.carTried, true);
  assert.ok(hits.some((u) => /cartelera/.test(u)));
});
