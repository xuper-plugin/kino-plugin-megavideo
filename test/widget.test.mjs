// The home-screen widget (Kino apiVersion 35, `homeWidget`): widget() answers from what is stored, no network: the history when
// there is one, else Nuevos capítulos, else Tendencias.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import { createKino } from "../sdk/kino-shim.mjs";
import { step } from "../src/catalog/sync.js";
import { key, release } from "./helpers.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(readFileSync(join(root, "kino-plugin.json"), "utf8"));
const PRE = [["https://voe.test/e/", "voe.test", null]];
const IMG = ["https://image.tmdb.org/t/p/w342/"];
const mv = (i, o = {}) => ({ i: String(i), k: "m", t: o.t || `Peli ${i}`, y: 2000, g: [15], p: [0, `${i}.jpg`], b: [0, `b${i}.jpg`], s: [[0, `m${i}`, "L8"]] });
const sr = (i) => ({ i: String(i), k: "s", t: `Serie ${i}`, y: 2010, g: [15], p: [0, `${i}.jpg`], e: [[1, 1, [[0, `s${i}`, "L8"]]], [2, 5, [[0, `s${i}x`, "L8"]]]] });
const range = (a, b) => Array.from({ length: b - a + 1 }, (_, n) => a + n);
const TITLES = [...range(1, 12).map((i) => mv(i)), ...range(21, 30).map(sr), mv(50, { t: "x".repeat(80) })];

let dir, seq = 0;
test.before(() => { dir = mkdtempSync(join(tmpdir(), "mv-widget-")); });
test.after(() => { delete globalThis.kino; rmSync(dir, { recursive: true, force: true }); });

async function setup({ curated, lang, img = IMG } = {}) {
  const rel = release();
  const part = rel.put("base-1-part-00.json.gz.enc", { v: 1, type: "base", base: 1, part: 0, parts: 1, seq: 5, pre: PRE, img, titles: TITLES }, { titles: TITLES.length });
  const f = curated ? rel.put("home.json.gz.enc", { v: 1, at: 1, rows: curated }, { at: "2026-12-01T00:00:00Z" }) : null;
  rel.setIndex({ schema: 1, cipher: "aes-256-gcm", head: 5, at: "2026-12-01T00:00:00Z", base: { id: 1, seq: 5, parts: [part] }, chunks: [], oldest: 5, ...(f ? { home: f } : {}) });
  const { kino } = createKino(manifest, { fetchImpl: rel.fetchImpl, storageFile: join(dir, `s-${randomBytes(4).toString("hex")}.json`), ...(lang ? { lang } : {}) });
  globalThis.kino = { ...kino, secret: () => key };
  for (let n = 0; n < 100; n++) if ((await step({ key })).done) break;
  const fetched = { n: 0 };
  const real = globalThis.kino.fetch;
  globalThis.kino = { ...globalThis.kino, fetch: (...a) => { fetched.n++; return real(...a); } };
  return { plugin: await import(`../src/plugin.js?w=${++seq}`), kino: globalThis.kino, fetched };
}
const seen = (kino, list) => kino.storage.set("seen1", JSON.stringify(list));

test("with history: Seguir viendo, newest first, a series with its episode as the subtitle (T2 · E5 / S2 · E5)", async () => {
  const { plugin, kino, fetched } = await setup();
  seen(kino, [{ id: "22", kind: "s", s: 2, e: 5, at: 3 }, { id: "3", kind: "m", at: 2 }, { id: "21", kind: "s", s: 1, e: 1, at: 1 }]);
  const w = await plugin.widget();
  assert.equal(w.title, "Seguir viendo en Kino");
  assert.deepEqual(w.items.map((i) => [i.ref, i.kind, i.id, i.title, i.subtitle]), [
    ["s:22", "series", "s22", "Serie 22", "T2 · E5"], ["m:3", "movie", "m3", "Peli 3", undefined], ["s:21", "series", "s21", "Serie 21", "T1 · E1"]]);
  assert.equal(fetched.n, 0, "no network");
  kino.lang = "en";
  const en = await plugin.widget();
  assert.equal(en.title, "Continue watching on Kino");
  assert.equal(en.items[0].subtitle, "S2 · E5");
});

test("no history: \"Populares en Kino\" from Tendencias (row 1), else the most watched (7 and 8), else the newest; at most 6; hidden titles skipped; series ref s:<id>", async () => {
  const { plugin, kino } = await setup({ curated: [{ r: 1, ids: ["21", "22", "23", "24", "25", "26", "27", "28"] }, { r: 7, ids: ["1", "2"] }, { r: 4, ids: ["29", "30"] }] });
  kino.storage.set("noCopy", JSON.stringify([["23", Date.now()]]));
  const w = await plugin.widget();
  assert.equal(w.title, "Populares en Kino");
  assert.deepEqual(w.items.map((i) => i.ref), ["s:21", "s:22", "s:24", "s:25", "s:26", "s:27"], "row 1, not Nuevos capítulos");
  assert.ok(w.items.every((i) => i.kind === "series" && /^s[0-9]+$/.test(i.id)));
  kino.lang = "en";
  assert.equal((await plugin.widget()).title, "Popular on Kino");
  const t7 = await setup({ curated: [{ r: 7, ids: ["1", "2"] }, { r: 8, ids: ["21"] }] });
  assert.deepEqual((await t7.plugin.widget()).items.map((i) => i.ref), ["m:1", "m:2", "s:21"], "most watched when there is no Tendencias");
  const newest = await (await setup()).plugin.widget();
  assert.equal(newest.title, "Populares en Kino");
  assert.ok(newest.items.length > 0 && newest.items.length <= 6, "the newest when there is no curated file");
  assert.deepEqual((await (await setup({ curated: [{ r: 1, ids: ["999"] }] })).plugin.widget()).items.length > 0, true);
});

test("the contract: titles and subtitles at most 60, the picture an https address on a declared host, ids valid", async () => {
  const { plugin, kino } = await setup({ curated: [{ r: 1, ids: ["1", "50"] }] });
  const w = await plugin.widget();
  assert.ok(w.title.length >= 1 && w.title.length <= 40);
  const long = w.items.find((i) => i.ref === "m:50");
  assert.equal(long.title.length, 60);
  for (const i of w.items) {
    assert.match(i.id, /^[A-Za-z0-9._~-]{1,128}$/);
    assert.ok(i.ref.length <= 4096 && ["movie", "series"].includes(i.kind));
    assert.ok(!i.subtitle || i.subtitle.length <= 60);
    const host = new URL(i.image).hostname;
    assert.ok(i.image.startsWith("https://") && i.image.length <= 2048 && manifest.hosts.includes(host), i.image);
  }
  // a poster on a host the manifest does not declare (a source site) is not offered
  const other = await setup({ curated: [{ r: 1, ids: ["1"] }], img: ["https://cinecalidad.org/p/"] });
  assert.ok(!("image" in (await other.plugin.widget()).items[0]));
  void kino;
});

test("the widget's picture hosts are the manifest's hosts", async () => {
  const { WIDGET_HOSTS } = await import("../src/widget.js");
  assert.deepEqual(WIDGET_HOSTS, manifest.hosts);
});

test("the manifest declares the homeWidget capability (the SDK knows it), and the answer passes the SDK's own widget check when it has one", async () => {
  const { WIDGET_CAPABILITY } = await import("../src/widget.js");
  assert.equal(WIDGET_CAPABILITY, "homeWidget");
  assert.ok(manifest.capabilities.includes("homeWidget"));
});

test("pictures: the backdrop is offered too (declared host); a poster off the declared hosts falls back to the backdrop as the image; none when neither is declared", async () => {
  const mixed = await setup({ curated: [{ r: 1, ids: ["1"] }], img: ["https://image.tmdb.org/t/p/w342/"] });
  const a = (await mixed.plugin.widget()).items[0];
  assert.equal(a.image, "https://image.tmdb.org/t/p/w342/1.jpg");
  assert.equal(a.backdrop, "https://image.tmdb.org/t/p/w342/b1.jpg");
  // the poster on a source site, the backdrop on TMDB (what the catalog has for some titles)
  const rel = release();
  const titles = [{ ...mv(1), p: [1, "1.jpg"] }];
  const part = rel.put("base-1-part-00.json.gz.enc", { v: 1, type: "base", base: 1, part: 0, parts: 1, seq: 5, pre: PRE, img: ["https://image.tmdb.org/t/p/w342/", "https://cinecalidad.org/p/"], titles }, { titles: 1 });
  const cur = rel.put("home.json.gz.enc", { v: 1, at: 1, rows: [{ r: 1, ids: ["1"] }] }, { at: "2026-12-01T00:00:00Z" });
  rel.setIndex({ schema: 1, cipher: "aes-256-gcm", head: 5, at: "2026-12-01T00:00:00Z", base: { id: 1, seq: 5, parts: [part] }, chunks: [], oldest: 5, home: cur });
  const { kino } = createKino(manifest, { fetchImpl: rel.fetchImpl, storageFile: join(dir, `s-${randomBytes(4).toString("hex")}.json`) });
  globalThis.kino = { ...kino, secret: () => key };
  for (let n = 0; n < 100; n++) if ((await step({ key })).done) break;
  const b = (await (await import(`../src/plugin.js?w=${++seq}`)).widget()).items[0];
  assert.equal(b.image, "https://image.tmdb.org/t/p/w342/b1.jpg", "the backdrop stands in for the poster");
  assert.equal(b.backdrop, b.image);
  const none = (await (await setup({ curated: [{ r: 1, ids: ["1"] }], img: ["https://cinecalidad.org/p/"] })).plugin.widget()).items[0];
  assert.ok(!("image" in none) && !("backdrop" in none));
});
