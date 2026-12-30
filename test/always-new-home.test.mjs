// Inicio is always "La cartelera": every state of the file and of the home data, through the real screen(), phone and TV, in both
// languages; the page built from the plain rows; Retry and the timers that ask again.
import { test } from "node:test";
import assert from "node:assert/strict";
import { gzipSync, gunzipSync } from "node:zlib";
import { checkScreenTree, countNodes } from "../sdk/screen.mjs";

const store = new Map();
let file = null, hits = [];
globalThis.kino = {
  lang: "es",
  fetch: async (u) => { hits.push(u); if (/cartelera/.test(u) && file) return { ok: true, base64: () => gzipSync(JSON.stringify(file)).toString("base64") }; return { ok: false, status: 404 }; },
  crypto: { gunzip: (b) => gunzipSync(Buffer.from(b, "base64")).toString("utf8") },
  log() {}, storage: { get: (k) => store.get(k) ?? null, set: (k, v) => store.set(k, v) }, config: { get: () => null },
};
const { screen, screenEvent } = await import("../src/plugin.js");
const { clearCartelera, carteleraStale, ensureCartelera, readCartelera, cleanCartelera } = await import("../src/data/cartelera.js");
const { resetHome } = await import("../src/data/home.js");
const { clearTreeCache } = await import("../src/ui/section.js");

const RESOLVER = "xuper-plugin/kino-plugin-kino-resolver";
const P = "https://image.tmdb.org/t/p/";
const card = (i, o = {}) => ({ id: "m" + i, ref: "m:" + i, title: "Titulo " + i, kind: "movie", year: "2026", poster: P + "w342/" + i + ".jpg", backdrop: P + "w780/" + i + ".jpg", ids: { tmdb: i }, ...o });
const cards = (from, n, o) => Array.from({ length: n }, (_, i) => card(from + i, o));
const row = (id, title, items, ref = "browse:" + id) => ({ id, title, titleEn: title + " (en)", ...(id === "seen" ? {} : { ref }), items });
/** The plain Home's rows, all full. */
const data = () => ({ at: Date.now(), seenAt: 0, hidden: 0, genre: {}, lang: {}, fresh: cards(900, 8), rows: [
  row("seen", "Seguir viendo", cards(100, 12, { badges: ["T1 · E2"] })),
  row("home.1", "Tendencias", cards(200, 12)),
  row("home.4", "Nuevos capítulos este mes", cards(300, 12, { badges: ["T2 · E5"] })),
  row("home.5", "Estrenos", cards(400, 12)),
  row("recent", "Películas recién agregadas", cards(500, 12)),
  row("recentTv", "Series recién agregadas", cards(600, 12)),
  ...[1, 2, 3, 4, 5].map((c) => row("cat." + c, "Categoria " + c, cards(700 + 20 * c, 12))),
] });
const day = (ago) => new Date(Date.now() - 5 * 3600e3 - ago * 86400e3).toISOString().slice(0, 10);
const ROWS = ["anime", "episodes", "netflix", "hbo", "apple", "kdramas", "cine", "best", "miedo", "familia"];
// badges as scripts/gen-cartelera.mjs gives them at most: a day whose premieres are all series, and the new episodes' row
const full = () => ({ v: 1, at: 1,
  hero: [1, 2, 3, 4, 5].map((i) => ({ card: card(i), tag: "ESTRENO", tagEn: "NEW", line: "Acción", lineEn: "Action" })), top10: cards(1100, 10),
  dates: Array.from({ length: 7 }, (_, d) => ({ day: day(d), items: cards(1200 + 20 * d, 12, { badge: "T2 · E5" }) })),
  rows: ROWS.map((id, r) => ({ id, title: "Fila " + id, titleEn: "Row " + id, wide: r % 2 === 0, items: cards(2000 + 40 * r, 30, id === "episodes" ? { badge: "T1 · E3" } : {}) })) });

const nodes = (t, out = []) => {
  if (Array.isArray(t)) { for (const x of t) nodes(x, out); return out; }
  if (!t || typeof t !== "object") return out;
  if (typeof t.type === "string") out.push(t);
  for (const [k, v] of Object.entries(t)) if (k !== "go" && v && typeof v === "object") nodes(v, out);
  return out;
};
const find = (t, key) => nodes(t).find((n) => n.key === key);
const timers = (t) => [].concat(t.every || []);
const ctx = (device, state = {}) => ({ device, state, route: { name: "main", params: {} }, installed: { [RESOLVER]: true },
  caps: ["immersive", "focusDetails", "focusLogo"], insets: { top: device === "tv" ? 0 : 37, bottom: 0, left: 0, right: 0 } });
const reset = () => { store.clear(); clearCartelera(); resetHome(); clearTreeCache(); file = null; hits = []; };
const keepData = (d = data()) => { store.set("ui1:home", JSON.stringify(d)); resetHome(); };
const keepFile = async (d = full()) => { file = d; await ensureCartelera(); file = null; clearCartelera(); };

/** The design, valid, within the limit, with every text in both languages, and nothing of the plain Home. */
function design(tree, device, label) {
  assert.ok(find(tree, device === "tv" ? "tvHero" : "carHero"), label + ": the design");
  for (const key of ["menuPill", "searchHolder", "tvRows", "tvTabs", "heroSkeleton", "heroGap", "top10", "moodsRow-plain"]) assert.ok(!find(tree, key), label + ": " + key);
  const r = checkScreenTree(tree, "es", undefined, { apiVersion: 35 });
  assert.deepEqual(r.dropped, [], label);
  assert.ok(countNodes(r.tree) <= 590, label + ": nodes " + countNodes(r.tree));
  for (const n of nodes(tree)) for (const k of ["text", "labelText", "title", "tooltip"]) if (typeof n[k] === "string" && n[k] && n.type !== "titleCard") assert.equal(typeof n[k + "En"], "string", `${label}: ${n.key} ${k}`);
  return countNodes(r.tree);
}

const STATES = {
  "first run, before any answer": async () => ({}),
  "the file answered 404": async () => { keepData(); return { carTried: true }; },
  "no network": async () => ({ carTried: true, homeFailed: true, homeLoad: false }),
  "a refused file": async () => { keepData(); file = { v: 2 }; await ensureCartelera(); return { carTried: true }; },
  "a copy a year old": async () => { keepData(); await keepFile(); store.set("carteleraAt", String(Date.now() - 365 * 86400e3)); return { carTried: true }; },
  "the view throwing": async () => { keepData({ rows: [null], fresh: [] }); return { carTried: true }; },
};

for (const device of ["phone", "tv"]) {
  for (const lang of ["es", "en"]) {
    for (const [label, arrange] of Object.entries(STATES)) {
      test(`${device} ${lang}, ${label}: the design`, async () => {
        reset();
        kino.lang = lang;
        const state = await arrange();
        const tree = await screen(ctx(device, state));
        kino.lang = "es";
        design(tree, device, label);
      });
    }
  }

  test(`${device}: the loading page has grey blocks, search and menu, and the load timer`, async () => {
    reset();
    const t = await screen(ctx(device));
    assert.ok(nodes(t).filter((n) => n.type === "Skeleton").length >= 4);
    assert.ok(nodes(t).filter((n) => n.type === "Skeleton").every((n) => n.h), "without an h Kino draws a block 80 dp high whatever its box");
    assert.ok(find(t, device === "tv" ? "tvNav-search" : "searchButton"));
    assert.ok(find(t, device === "tv" ? "tvNav-menu" : "menuButton"));
    assert.deepEqual(timers(t).map((e) => [e.ms, e.event]), [[1000, "homeTick"]]);
  });

  test(`${device}: nothing at all is one sentence and Retry, which asks for both again; so does a timer a few minutes later`, async () => {
    reset();
    for (const arrange of [STATES["no network"], STATES["the view throwing"]]) {
      reset();
      const state = await arrange();
      const t = await screen(ctx(device, state));
      assert.equal(find(t, "homeFailedRetry").onPressed, "homeRetry");
      assert.ok(find(t, "homeFailedText"));
      assert.deepEqual(timers(t).map((e) => [e.ms, e.event]), [[180000, "homeRetry"]]);
      const again = (await screenEvent({ name: "homeRetry", state })).state;
      assert.deepEqual([again.homeLoad, again.homeFailed, again.carTried], [true, false, false]);
      assert.ok(timers(await screen(ctx(device, { ...state, ...again }))).some((e) => e.ms === 1000 && /^homeTick/.test(e.event)));
    }
  });

  test(`${device}: a file that failed is asked for again after a few minutes and when Inicio is opened again`, async () => {
    reset();
    keepData();
    assert.deepEqual(timers(await screen(ctx(device, { carTried: true }))).map((e) => [e.ms, e.event]), [[180000, "homeFileRetry"]]);
    // the rows are fine: it asks for the file alone, the catalog is not read again
    const only = (await screenEvent({ name: "homeFileRetry", state: { carTried: true } })).state;
    assert.deepEqual([only.carTried, only.homeLoad, only.homeGen], [false, undefined, 1]);
    hits = [];
    assert.deepEqual((await screenEvent({ name: "homeTick.1", state: only })).state, { carTried: true });
    assert.ok(hits.length && hits.every((u) => /cartelera/.test(u)), "only the file");
    assert.equal((await screenEvent({ name: "nav.home", state: { section: "kind.m", carTried: true } })).state.carTried, false);
    assert.equal((await screenEvent({ name: "open", state: { carTried: true }, route: { name: "main", params: {} } })).state.carTried, false);
    await keepFile();
    assert.deepEqual(timers(await screen(ctx(device, { carTried: true }))), [], "a fresh file: no timer");
  });

  test(`${device}: the page built from the rows shows every plain row, opens a title from its first section, and gives way to the file`, async () => {
    reset();
    keepData();
    const t = await screen(ctx(device, { carTried: true }));
    console.log(`${device}, from rows: ${design(t, device, "rows")} nodes`);
    const slide = find(t, device === "tv" ? "tvInfo-m200" : "carSlide-m200");
    assert.equal((slide.onTap.go || slide.onTap).title.ref, "m:200");
    const shownText = JSON.stringify(t);
    for (const title of ["Top 10 de la semana", "Nuevos capítulos este mes", "Estrenos", "Películas recién agregadas", "Series recién agregadas", "Categoria 5", "Para reír"]) assert.ok(shownText.includes(title), title);
    // every title of the plain rows is a card, or its row opens whole
    for (const r of data().rows.filter((x) => x.ref && x.id !== "home.1")) assert.ok(shownText.includes(`"ref":"${r.ref}"`), r.id + " opens whole");
    for (const id of ["m100", "m200", "m209", "m300", "m400", "m500", "m600", "m720"]) assert.ok(shownText.includes(`"id":"${id}"`), id);
    assert.ok(!shownText.includes("Estrenos por fecha"), "no dates in the rows: no section");
    await keepFile();
    assert.ok(JSON.stringify(await screen(ctx(device, { carTried: true }))).includes("Fila anime"));
  });

  test(`${device}: the fullest page stays at 590 nodes or fewer`, async () => {
    reset();
    keepData();
    await keepFile();
    const state = { carTried: true, catchUp: true, importing: true, importPct: 40, tg: { fab: true, welcome: false, url: "https://t.me/x", img: "https://raw.githubusercontent.com/a/b.jpg" } };
    console.log(`${device}, full file: ${design(await screen(ctx(device, state)), device, "file")} nodes`);
    file = null; store.delete("cartelera"); store.delete("carteleraAt"); clearCartelera(); clearTreeCache();
    console.log(`${device}, full rows: ${design(await screen(ctx(device, state)), device, "rows")} nodes`);
  });
}

test("a day that is not a real date is left out", () => {
  const d = full();
  d.dates[0].day = "2026-99-99";
  d.dates[1].day = "2026-02-30";
  assert.deepEqual(cleanCartelera(d).dates.map((x) => x.day), full().dates.slice(2).map((x) => x.day));
});

for (const device of ["phone", "tv"]) {
  test(`${device}: a kept file that breaks the view leaves the failure page, drawn without it`, async () => {
    reset();
    keepData();
    await keepFile();
    readCartelera().hero = null;
    const t = await screen(ctx(device, { carTried: true }));
    design(t, device, "broken file");
    assert.equal(find(t, "homeFailedRetry").onPressed, "homeRetry");
    assert.equal((await screenEvent({ name: "homeRetry", state: { carTried: true } })).state.homeLoad, true, "a thrown Home read is loaded again");
  });
}

test("a damaged or refused copy with a recent carteleraAt does not block asking again", async () => {
  reset();
  store.set("carteleraAt", String(Date.now()));
  assert.equal(carteleraStale(), true, "no copy");
  store.set("cartelera", "broken");
  assert.equal(carteleraStale(), true, "a damaged one");
  store.set("cartelera", gzipSync(JSON.stringify({ v: 2 })).toString("base64"));
  assert.equal(carteleraStale(), true, "a refused one");
  await keepFile();
  assert.equal(carteleraStale(), false);
});
