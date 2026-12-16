// "Seguir viendo" from the plugin's own history (plan part I): no library permission.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import { createKino } from "../sdk/kino-shim.mjs";
import { resetHome } from "../src/data/home.js";
import { step } from "../src/catalog/sync.js";
import { key, release } from "./helpers.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(readFileSync(join(root, "kino-plugin.json"), "utf8"));
const RESOLVER = "xuper-plugin/kino-plugin-kino-resolver";
const installed = { [RESOLVER]: true };
const main = { name: "main", params: {} };
const PRE = [["https://voe.test/e/", "voe.test", null]];
const IMG = ["https://img.test/p/"];
const mv = (i, g = [15]) => ({ i: String(i), k: "m", t: `Peli ${i}`, y: 2000, g, p: [0, `${i}.jpg`], s: [[0, `m${i}`, "L8"]] });
const sr = (i, g = [15]) => ({ i: String(i), k: "s", t: `Serie ${i}`, y: 2010, g, p: [0, `${i}.jpg`], e: [[1, 1, [[0, `s${i}e1`, "L8"]]], [1, 2, [[0, `s${i}e2`, "L8"]]], [2, 5, [[0, `s${i}e5`, "L8"]]]] });
const TITLES = [mv(1), mv(2), mv(3), mv(4, [1, 10]), sr(21), sr(22), sr(23, [1, 10]), sr(24, [5, 10])];

let dir, seq = 0;
test.before(() => { dir = mkdtempSync(join(tmpdir(), "mv-seen-")); });
test.after(() => { delete globalThis.kino; rmSync(dir, { recursive: true, force: true }); });

async function setup({ lang, titles = TITLES, answers = {} } = {}) {
  resetHome(); // the home data in memory is the module's: a new kino starts with none
  const rel = release();
  const part = rel.put("base-1-part-00.json.gz.enc", { v: 1, type: "base", base: 1, part: 0, parts: 1, seq: 5, pre: PRE, img: IMG, titles }, { titles: titles.length });
  rel.setIndex({ schema: 1, cipher: "aes-256-gcm", head: 5, at: "2026-12-01T00:00:00Z", base: { id: 1, seq: 5, parts: [part] }, chunks: [], oldest: 5 });
  const { kino } = createKino(manifest, { fetchImpl: rel.fetchImpl, storageFile: join(dir, `s-${randomBytes(4).toString("hex")}.json`), ...(lang ? { lang } : {}) });
  const plugins = { call: async (a, c, arg) => { const r = answers[arg.url.split("/").pop()]; if (r instanceof Error) throw r; return r || { streams: [{ url: "https://cdn.test/x.m3u8", kind: "hls" }] }; } };
  globalThis.kino = { ...kino, plugins, secret: () => key };
  for (let n = 0; n < 100; n++) if ((await step({ key })).done) break;
  return { plugin: await import(`../src/plugin.js?s=${++seq}`), kino: globalThis.kino };
}
const nodes = (t, out = []) => { if (Array.isArray(t)) { for (const x of t) nodes(x, out); return out; } if (!t || typeof t !== "object") return out; if (typeof t.type === "string") out.push(t); for (const v of Object.values(t)) if (v && typeof v === "object") nodes(v, out); return out; };
const ev = (name, state) => ({ name, state, route: main, device: "phone" });
/** The rails of a section (open, its nav event, the timer that reads the data, the screen). */
async function tab(plugin, section) {
  let state = (await plugin.screenEvent(ev("open", {}))).state;
  state = { ...state, ...((await plugin.screenEvent(ev("nav." + section, state))) || {}).state };
  state = { ...state, ...((await plugin.screenEvent(ev("homeTick", state))) || {}).state };
  return nodes(await plugin.screen({ state, device: "phone", installed, route: main })).filter((n) => n.type === "titleRail");
}
const refs = (r) => r.items.map((i) => i.ref);
const seen = (kino) => JSON.parse(kino.storage.get("seen1") || "[]");

test("a play that gives a stream is remembered: newest first, a series by its latest episode, at most 40", async () => {
  const { plugin, kino } = await setup();
  await plugin.resolve("m:1");
  await plugin.resolve("e:21:1:2");
  await plugin.resolve("e:22:1:1");
  await plugin.resolve("e:21:2:5");
  await plugin.resolve("m:1");
  assert.deepEqual(seen(kino).map((x) => [x.id, x.kind, x.s, x.e]), [["1", "m", undefined, undefined], ["21", "s", 2, 5], ["22", "s", 1, 1]]);
  assert.ok(seen(kino).every((x) => typeof x.at === "number"));
  const many = Array.from({ length: 50 }, (_, n) => ({ id: String(900 + n), kind: "m", at: 1 }));
  kino.storage.set("seen1", JSON.stringify(many));
  await plugin.resolve("m:2");
  assert.equal(seen(kino).length, 40);
  assert.equal(seen(kino)[0].id, "2");
});

test("a play that failed is not remembered; a play of one copy that works is", async () => {
  const dead = Object.assign(new Error("x"), { code: "unavailable" });
  const { plugin, kino } = await setup({ answers: { m3: dead, s21e1: dead } });
  await assert.rejects(plugin.resolve("m:3"));
  await assert.rejects(plugin.resolve("e:21:1:1"));
  assert.deepEqual(seen(kino), []);
  await plugin.resolve("m:4");
  assert.deepEqual(seen(kino).map((x) => x.id), ["4"]);
});

test("home(): Seguir viendo is the first row; a series card says T<season> · E<episode> (S1 · E2 in English)", async () => {
  const { plugin } = await setup();
  assert.ok(!(await plugin.home()).some((r) => r.id === "seen"), "nothing watched: no row");
  await plugin.resolve("m:2");
  await plugin.resolve("e:21:1:2");
  const rows = await plugin.home();
  assert.equal(rows[0].id, "seen");
  assert.equal(rows[0].title, "Seguir viendo");
  assert.deepEqual(rows[0].items.map((i) => i.ref), ["s:21", "m:2"]);
  assert.deepEqual(rows[0].items[0].badges, ["T1 · E2"]);
  assert.equal(rows[0].items[1].badges, undefined);
  const en = await setup({ lang: "en-US" });
  await en.plugin.resolve("e:22:2:5");
  const row = (await en.plugin.home())[0];
  assert.equal(row.title, "Continue watching");
  assert.deepEqual(row.items[0].badges, ["S2 · E5"]);
});

test("Seguir viendo keeps a title with no poster and no id (the other rows leave it out)", async () => {
  const bare = { ...mv(9), t: "Sin poster" }; delete bare.p;
  const { plugin } = await setup({ titles: [...TITLES, bare] });
  await plugin.resolve("m:9");
  const rows = await plugin.home();
  assert.deepEqual(rows[0].items.map((i) => i.ref), ["m:9"]);
  assert.ok(rows.slice(1).every((r) => !r.items.some((i) => i.ref === "m:9")));
});

test("the sections: movies shows the movies watched, series the series, a category its own titles; Seguir viendo has all of them", async () => {
  const { plugin } = await setup();
  for (const r of ["m:1", "e:21:1:1", "m:4", "e:23:1:1", "e:24:1:2"]) await plugin.resolve(r);
  const first = async (id) => (await tab(plugin, id))[0];
  const movies = await first("kind.m");
  assert.equal(movies.key, "rail-seen");
  assert.deepEqual(refs(movies), ["m:4", "m:1"]);
  const series = await first("kind.s");
  assert.deepEqual(refs(series), ["s:24", "s:23", "s:21"]);
  assert.deepEqual(series.items.map((i) => i.badges[0]), ["T1 · E2", "T1 · E1", "T1 · E1"]);
  const anime = await first("cat.1");
  assert.equal(anime.key, "rail-seen");
  assert.deepEqual(refs(anime), ["s:24", "s:23", "m:4"], "Anime and Donghua titles only");
  // Seguir viendo: the grid of the whole history
  let state = (await plugin.screenEvent(ev("open", {}))).state;
  state = { ...state, ...(await plugin.screenEvent(ev("nav.seen", state))).state };
  state = { ...state, ...(await plugin.screenEvent(ev("homeTick", state))).state };
  const grid = nodes(await plugin.screen({ state, device: "phone", installed, route: main })).find((n) => n.type === "titleGrid");
  assert.deepEqual(refs(grid), ["s:24", "s:23", "m:4", "s:21", "m:1"]);
});

test("a title that is no longer in the catalog leaves the row and the history; a hidden one only the row", async () => {
  const { plugin, kino } = await setup();
  await plugin.resolve("m:1");
  await plugin.resolve("m:2");
  await plugin.resolve("m:3");
  kino.storage.set("seen1", JSON.stringify([{ id: "777", kind: "m", at: 9 }, ...seen(kino)]));
  kino.storage.set("noCopy", JSON.stringify([["2", Date.now()]]));
  const rows = await plugin.home();
  assert.deepEqual(rows[0].items.map((i) => i.ref), ["m:3", "m:1"]);
  assert.deepEqual(seen(kino).map((x) => x.id), ["3", "2", "1"], "777 is gone, 2 stays (it is only hidden)");
});

test("no permission was added: the manifest asks for no library", () => {
  assert.ok(!manifest.capabilities.includes("library"));
  assert.ok(!manifest.capabilities.includes("schedule"));
});

test("the history is not pruned while a base is coming in (its titles may just not be imported yet)", async () => {
  const { plugin, kino } = await setup();
  await plugin.resolve("m:1");
  kino.storage.set("seen1", JSON.stringify([{ id: "777", kind: "m", at: 9 }, ...seen(kino)]));
  kino.storage.set("importBase", "x"); // an import in flight
  await plugin.home();
  assert.deepEqual(seen(kino).map((x) => x.id), ["777", "1"]);
  kino.storage.remove("importBase");
  await plugin.home();
  assert.deepEqual(seen(kino).map((x) => x.id), ["1"]);
});

test("the history is not pruned when Kino emptied the catalog (no title is found at all)", async () => {
  const { plugin, kino } = await setup();
  await plugin.resolve("m:1");
  await plugin.resolve("m:2");
  await kino.catalog.clear(); // the lists still say ready: the catalog was reset under them
  await plugin.home();
  assert.deepEqual(seen(kino).map((x) => x.id), ["2", "1"], "the history waits for the catalog to come back");
});
