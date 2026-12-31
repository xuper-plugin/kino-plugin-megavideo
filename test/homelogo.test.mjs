// Home logos learned from TMDB (kino.meta) for the titles the curated file has none for: "Seguir viendo" first, a few per tick.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import { createKino } from "../sdk/kino-shim.mjs";
import { step, ensureFresh } from "../src/catalog/sync.js";
import { resetHome, loadHome, logosWanted } from "../src/data/home.js";
import { heroSlides } from "../src/ui/hero.js";
import { key, release } from "./helpers.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(readFileSync(join(root, "kino-plugin.json"), "utf8"));
const PRE = [["https://voe.test/e/", "voe.test", null]];
const mv = (i) => ({ i: String(i), k: "m", t: `Peli ${i}`, y: 2000, g: [15], p: [0, `${i}.jpg`], b: [0, `${i}b.jpg`], s: [[0, `m${i}a`, "L8"], [0, `m${i}b`, "E4"]] });
const TITLES = [1, 2, 3, 4, 5, 6].map(mv);
const TMDB = "https://image.tmdb.org/t/p/w500";

let dir, seq = 0;
test.before(() => { dir = mkdtempSync(join(tmpdir(), "mv-homelogo-")); });
test.after(() => { delete globalThis.kino; rmSync(dir, { recursive: true, force: true }); });

/** A catalog of TITLES with a curated file (logos for "1" only), "3" in the history, and [meta] as kino.meta (undefined: none). */
async function setup(meta) {
  const rel = release();
  const part = rel.put("base-1-part-00.json.gz.enc", { v: 1, type: "base", base: 1, part: 0, parts: 1, seq: 5, pre: PRE, img: ["https://img.test/p/"], titles: TITLES }, { titles: TITLES.length });
  const f = rel.put("home.json.gz.enc", { v: 1, at: 1, rows: [{ r: 1, ids: ["1", "2", "4"] }], logos: { 1: "/cur1.png" } }, { at: "2026-12-01T00:00:00Z" });
  rel.setIndex({ schema: 1, cipher: "aes-256-gcm", head: 5, at: "2026-12-01T00:00:00Z", base: { id: 1, seq: 5, parts: [part] }, chunks: [], oldest: 5, home: f });
  const { kino } = createKino(manifest, { fetchImpl: rel.fetchImpl, storageFile: join(dir, `s-${randomBytes(4).toString("hex")}.json`) });
  globalThis.kino = { ...kino, secret: () => key, meta: undefined };
  if (meta) { meta.byTitle = true; globalThis.kino.meta = meta; }
  for (let n = 0; n < 100; n++) if ((await step({ key })).done) break;
  await ensureFresh({ force: true, key });
  kino.storage.set("seen1", JSON.stringify([{ id: "3", kind: "m", at: 2 }, { id: "1", kind: "m", at: 1 }]));
  const plugin = await import(`../src/plugin.js?l=${++seq}`);
  resetHome();
  return { kino: globalThis.kino, plugin };
}
const tick = (plugin, state) => plugin.screenEvent({ name: "homeTick", state, route: { name: "main", params: {} }, device: "tv" });
const fake = (calls = []) => async (q) => { calls.push(q.title); return { logo: `https://image.tmdb.org/t/p/w500/${q.title.replace(/\W/g, "")}.png`, ids: { tmdb: 7 } }; };

test("a Seguir viendo title with no curated logo gets TMDB's after a tick; the curated one keeps priority", async () => {
  const calls = [];
  const { plugin } = await setup(fake(calls));
  const d = await loadHome();
  assert.equal(d.logo.m1, TMDB + "/cur1.png");
  assert.equal(d.logo.m3, undefined, "nothing asked while the first draw is built");
  assert.equal(logosWanted(), true);
  globalThis.kino.storage.set("importBase", "3/another base");
  assert.equal(logosWanted(), false, "the catalog coming in does not wait behind TMDB");
  globalThis.kino.storage.remove("importBase");
  const r = await tick(plugin, { homeLogo: true });
  assert.equal(d.logo.m3, TMDB + "/Peli3.png");
  assert.equal(d.logo.m1, TMDB + "/cur1.png", "curated first");
  assert.ok(!calls.includes("Peli 1"), "a title with a curated logo is not asked");
  assert.equal(calls[0], "Peli 3", "history first");
  assert.equal(typeof r.state.homeLogo, "boolean");
  // the hero reads it, and a new load keeps what was learned
  const slides = heroSlides(d, "");
  assert.equal(slides.find((x) => x.id === "m3").logo, TMDB + "/Peli3.png", "the hero draws it");
  assert.equal(slides.find((x) => x.id === "m1").logo, TMDB + "/cur1.png");
  resetHome();
  assert.equal((await loadHome()).logo.m3, TMDB + "/Peli3.png");
});

test("kino.meta absent or failing leaves the home as it was, with no error", async () => {
  let { plugin } = await setup(undefined);
  const d = await loadHome();
  assert.equal(logosWanted(), false);
  assert.deepEqual((await tick(plugin, { homeLogo: true, carTried: true })).state, { homeLogo: false });
  assert.equal(d.logo.m3, undefined);
  ({ plugin } = await setup(async () => { throw new Error("boom"); }));
  const e = await loadHome();
  assert.deepEqual((await tick(plugin, { homeLogo: true, carTried: true })).state, { homeLogo: false });
  assert.equal(e.logo.m3, undefined);
  ({ plugin } = await setup(async () => null));
  const n = await loadHome();
  await tick(plugin, { homeLogo: true });
  assert.equal(n.logo.m3, undefined, "no match: no logo");
});
