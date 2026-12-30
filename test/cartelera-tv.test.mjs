// "La cartelera" on the TV: the screen's order, the focus (autofocus, boxes, keys, the way back), the hero's pages, the premieres'
// groups, no Telegram button on a TV, the limits.
import { test } from "node:test";
import assert from "node:assert/strict";
import { gzipSync, gunzipSync } from "node:zlib";
import { checkScreenTree, countNodes } from "../sdk/screen.mjs";

const store = new Map();
let file = null;
globalThis.kino = {
  fetch: async (u) => (/cartelera/.test(u) && file ? { ok: true, base64: () => gzipSync(JSON.stringify(file)).toString("base64") } : { ok: false, status: 404 }),
  crypto: { gunzip: (b) => gunzipSync(Buffer.from(b, "base64")).toString("utf8") },
  log() {}, storage: { get: (k) => store.get(k) ?? null, set: (k, v) => store.set(k, v) }, config: { get: () => null },
};
const { ensureCartelera, clearCartelera } = await import("../src/data/cartelera.js");
const { sectionTree, clearTreeCache } = await import("../src/ui/section.js");
const { tgDecorate } = await import("../src/telegram.js");
const { screenEvent } = await import("../src/plugin.js");

const P = "https://image.tmdb.org/t/p/";
const card = (i, o = {}) => ({ id: "m" + i, ref: "m:" + i, title: "Titulo " + i, kind: "movie", year: "2026", poster: P + "w342/" + i + ".jpg", backdrop: P + "w780/" + i + ".jpg", ids: { tmdb: i }, ...o });
const cards = (from, n) => Array.from({ length: n }, (_, i) => card(from + i));
const day = (ago) => new Date(Date.now() - 5 * 3600e3 - ago * 86400e3).toISOString().slice(0, 10);
const ROWS = ["anime", "episodes", "netflix", "hbo", "apple", "kdramas", "cine", "best", "miedo", "familia"];
const WIDE = ["anime", "netflix", "hbo", "apple", "familia"];
const full = (slides = 5) => ({ v: 1, at: 1,
  hero: Array.from({ length: slides }, (_, i) => ({ card: card(i + 1), tag: "ESTRENO DE LA SEMANA", tagEn: "NEW THIS WEEK", line: "Acción · 2026", lineEn: "Action · 2026" })),
  top10: cards(100, 10),
  dates: Array.from({ length: 7 }, (_, d) => ({ day: day(d), items: cards(200 + 20 * d, 12) })),
  rows: ROWS.map((id, r) => ({ id, title: "Fila " + id, titleEn: "Row " + id, wide: WIDE.includes(id), items: cards(1000 + 40 * r, 30) })) });
const row = (id) => ({ id, title: id, titleEn: id, ref: "browse:" + id, items: cards(30000, 20) });
const home = () => ({ at: 1, genre: {}, fresh: [], rows: ["seen", "home.1", "home.4", "home.5", "recent", "cat.1", "cat.2", "cat.3", "cat.4", "cat.5"].map(row) });
const ctx = (state = { carTried: true }, device = "tv") => ({ device, state, caps: ["immersive", "focusDetails", "focusLogo"] });
const nodes = (t, out = []) => {
  if (Array.isArray(t)) { for (const x of t) nodes(x, out); return out; }
  if (!t || typeof t !== "object") return out;
  if (typeof t.type === "string") out.push(t);
  for (const [k, v] of Object.entries(t)) if (k !== "go" && v && typeof v === "object") nodes(v, out);
  return out;
};
const find = (t, key) => nodes(t).find((n) => n.key === key);
const depth = (n) => (n && typeof n === "object" ? Math.max(0, ...Object.values(n).map(depth)) + (typeof n.type === "string" ? 1 : 0) : 0);
const stops = (t) => nodes(t).filter((n) => n.onTap);
const load = async (d = full()) => { store.clear(); clearCartelera(); clearTreeCache(); file = d; await ensureCartelera(); };
const draw = (state, data = home()) => sectionTree(ctx(state), data, "home");

test("order, one autofocus on page 1's Ver ahora, valid and within the limits", async () => {
  await load();
  const t = draw();
  assert.equal(t.immersive, true);
  assert.ok(!t.every && !t.floatingActionButton);
  assert.deepEqual(find(t, "tvHome").children.map((n) => n.key), ["tvHero", "tv-seen-title", "tv-seen-row", "tvTopT", "tvTop-row", "tvDatesT", "tvDate-row",
    ...ROWS.flatMap((id) => ["tvRowT-" + id, `tv-${id}-row`]), "tvMoodsT", "tvMoods", ...[3, 4, 5].flatMap((c) => [`tv-cat_${c}-title`, `tv-cat_${c}-row`]), "tvEnd"]);
  assert.deepEqual(nodes(t).filter((n) => n.autofocus).map((n) => n.key), ["tvWatch-m1"]);
  const r = checkScreenTree(t, "es", undefined, { apiVersion: 35 });
  assert.deepEqual(r.dropped, []);
  assert.ok(countNodes(r.tree) <= 560, "nodes " + countNodes(r.tree));
  assert.ok(depth(t) <= 10, "depth " + depth(t));
  console.log(`tv: ${countNodes(r.tree)} nodes, depth ${depth(t)}`);
  for (const n of nodes(t)) {
    if (n.type === "Image") assert.ok(n.aspect || n.h, "aspect or h: " + n.key);
    for (const k of ["w", "h"]) if (n[k] !== undefined) assert.ok([16, 24, 32, 40, 48, 64, 80, 96, 120, 160, 200, 240].includes(n[k]), n.key + "." + k);
  }
});

test("focus: boxes with a radius and their own key; what opens a page remembers it; cards say what they are", async () => {
  await load();
  const t = draw();
  const keys = stops(t).map((n) => n.key);
  assert.equal(new Set(keys).size, keys.length);
  for (const n of stops(t)) {
    assert.ok(["Stack", "Row"].includes(n.type) && n.radius && n.key, n.type + " " + n.key);
    if (typeof n.onTap === "object") assert.deepEqual(n.onTap.ui, [{ focus: n.key }], n.key);
    else assert.match(n.onTap, /^(nav\.|searchWait)/, n.key);
  }
  for (const n of stops(t).filter((x) => /^tv(Top|Date|)-/.test(x.key) && !x.key.endsWith("-more"))) {
    assert.ok(n.focusData && n.focusData.title, n.key);
    // a wide card shows its name; the others say it in Kino's hint
    assert.equal(!!(n.tooltip && n.tooltipEn), !n.children.some((x) => x.type === "Text"), n.key);
  }
  assert.equal(find(t, "tvWatch-m1").onTap.go.play.ref, "m:1");
  assert.equal(find(t, "tvInfo-m1").onTap.go.title.ref, "m:1");
  assert.equal(find(t, "tvTop-m100").tooltip, "Titulo 100 · Película · 2026");
  assert.deepEqual(nodes(t).filter((n) => n.focusSlot).map((n) => n.key), ["tvBackdrop"]);
  assert.equal(find(t, "tv-cat_3-more").onTap.go.browse.ref, "browse:cat.3");
  // a newer file with the same titles: the same keys
  await load({ ...full(), at: 2 });
  assert.deepEqual(stops(draw()).map((n) => n.key), keys);
});

test("hero: no autoplay, its own dots, three posters with the peeking ones wrapping round", async () => {
  for (const n of [5, 4, 3]) {
    await load(full(n));
    const t = draw();
    const pager = find(t, "tvPages" + n);
    assert.equal(pager.autoPlayMs, undefined);
    assert.equal(pager.children.length, n);
    assert.equal(new Set(pager.children.map((p) => find(p, "tvDots-" + p.key.slice(8)).url)).size, n);
    pager.children.forEach((p, i) => {
      const k = p.key.slice(8);
      assert.deepEqual([find(p, "tvPoster-" + k).url, find(p, "tvPeek1-" + k).url, find(p, "tvPeek2-" + k).url],
        [0, 1, 2].map((d) => `${P}w342/${((i + d) % n) + 1}.jpg`));
    });
  }
});

test("premieres: five days and five titles at most, today first and highlighted, in both languages", async () => {
  await load();
  const heads = nodes(find(draw(), "tvDate-row")).filter((n) => /^tvDay-/.test(n.key));
  assert.equal(heads.length, 5);
  assert.deepEqual(heads.map((h) => h.background), ["primary", "surfaceVariant", "surfaceVariant", "surfaceVariant", "surfaceVariant"]);
  assert.match(heads[0].children[0].text, /^Hoy · \d+ \w{3}$/);
  assert.match(heads[0].children[0].textEn, /^Today · \w{3} \d+$/);
  assert.equal(stops(find(draw(), "tvDate-row")).length, 25);
});

test("no Telegram button on a TV, still on the phone", () => {
  const tg = { fab: true, welcome: false, url: "https://t.me/Kinoapptv", img: "https://raw.githubusercontent.com/a/b.jpg" };
  const tree = { type: "Scaffold", body: { type: "Column", key: "x", children: [] } };
  assert.equal(tgDecorate(tree, ctx({ tg })), tree);
  assert.equal(tgDecorate(tree, ctx({ tg }, "phone")).floatingActionButton.key, "tgFab");
});

test("the download's line is thin and takes no focus; without home data the file still draws", async () => {
  await load();
  const line = find(draw({ carTried: true, importing: true, importPct: 23 }), "importing");
  assert.equal(line.type, "Row");
  assert.equal(stops(line).length, 0);
  assert.ok(line.positioned);
  const t = draw({ carTried: true }, null);
  assert.ok(find(t, "tvHero") && t.every, "drawn while today's home loads");
});

test("the file is asked for from the TV; without it the TV's Inicio is the same design from the rows", async () => {
  store.clear(); clearCartelera(); clearTreeCache(); file = null;
  const t = draw({});
  assert.ok(find(t, "tvHome") && !find(t, "tvRows") && t.every.event === "homeTick", "the design, and the timer");
  assert.equal(draw().every.event, "homeFileRetry", "asked and failed: again in a few minutes");
  file = full();
  assert.equal((await screenEvent({ name: "homeTick", state: {}, device: "tv" })).state.carTried, true);
  assert.ok(find(draw(), "tvDate-row"));
});

test("focus between rows: the stops of every row, and the bar's, sit in a real Row (Kino keeps the column only there)", () => {
  const t = draw({ carTried: true });
  const strips = nodes(t).filter((n) => n.type === "SingleChildScrollView" && n.direction === "horizontal" && n.key !== "tvMoods");
  assert.ok(strips.length > 5);
  for (const s of strips) assert.ok(s.children.length === 1 && s.children[0].type === "Row" && s.children[0].children.length > 1, s.key);
  assert.equal(find(t, "tvNav").type, "Row");
});
