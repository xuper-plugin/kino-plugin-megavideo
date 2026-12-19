// Interim catch-up: Kino's Home call applies the changes famili published, without the person opening MegaVideo.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import { gzipSync } from "node:zlib";
import { createKino } from "../sdk/kino-shim.mjs";
import { step, status, markRefreshDue } from "../src/catalog/sync.js";
import { key, release } from "./helpers.mjs";
import { homeStep, search } from "../src/plugin.js";
import { resetHome, fetchPreHome } from "../src/data/home.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(readFileSync(join(root, "kino-plugin.json"), "utf8"));
const PRE = [["https://voe.test/e/", "voe.test", null]];
const IMG = ["https://img.test/p/"];
const movie = (n) => ({ i: String(n), k: "m", t: `Peli ${n}`, y: 2000, g: [15], p: [0, `${n}.jpg`], s: [[0, `m${n}`, "L8"]] });

let dir;
test.before(() => { dir = mkdtempSync(join(tmpdir(), "mv-homestep-")); });
test.after(() => { delete globalThis.kino; rmSync(dir, { recursive: true, force: true }); });

/** `pre`: the release also has famili's prebuilt Home. */
function fresh({ pre = false } = {}) {
  const rel = release();
  const part = rel.put("base-1-part-00.json.gz.enc", { v: 1, type: "base", base: 1, part: 0, parts: 1, seq: 5, pre: PRE, img: IMG, titles: [1, 2, 3].map(movie) }, { titles: 3 });
  rel.setIndex({ schema: 1, cipher: "aes-256-gcm", head: 5, at: "2026-12-01T00:00:00Z", base: { id: 1, seq: 5, parts: [part] }, chunks: [], oldest: 5 });
  const card = { id: "m1", ref: "m:1", title: "Peli 1", kind: "movie" };
  const gz = gzipSync(JSON.stringify({ at: 1, seenAt: 0, hidden: 0, rows: [{ id: "recent", title: "Recientes", items: [card] }], fresh: [card], genre: {} }));
  const fetchImpl = async (url, o) => (pre && String(url).endsWith("/home-screen.json.gz") ? new Response(gz, { status: 200 }) : rel.fetchImpl(url, o));
  const { kino } = createKino(manifest, { fetchImpl, storageFile: join(dir, `s-${randomBytes(4).toString("hex")}.json`) });
  globalThis.kino = { ...kino, secret: () => key };
  const publish = () => {
    const c = rel.put("chunk-1-6-7.json.gz.enc", { v: 1, type: "chunk", n: 1, from: 6, to: 7, pre: PRE, img: IMG, titles: [{ i: "99", k: "m", t: "Peli Nueva 99", y: 2026, g: [15], p: [0, "99.jpg"] }], servers: [["99", null, null, 0, "m99", "L8", 1]] }, { n: 1, from: 6, to: 7, sealed: false });
    rel.setIndex({ schema: 1, cipher: "aes-256-gcm", head: 7, at: "2026-12-02T00:00:00Z", base: { id: 1, seq: 5, parts: [part] }, chunks: [c], oldest: 6 });
  };
  return { publish, rel };
}

test("homeStep does nothing without a usable catalog (the first base needs the screen)", async () => {
  fresh();
  assert.equal(status().usable, false);
  assert.equal(await homeStep(1_000_000), false);
});

test("homeStep applies a published change, at most once a minute", async () => {
  const { publish } = fresh();
  for (let n = 0; n < 20 && !status().ready; n++) await step({ key });
  assert.equal(status().ready, true);
  assert.equal((await search("Nueva")).length, 0);
  publish();
  markRefreshDue(); // the index is read again on the next step (as after resolve, or when the stored one is old)
  const t = 5_000_000;
  assert.equal(await homeStep(t), true);
  for (let n = 0; n < 5 && (await search("Nueva")).length === 0; n++) assert.equal(await homeStep(t + 61_000 * (n + 1)), true);
  assert.equal((await search("Nueva")).length, 1, "the new title is searchable without opening the screen");
  const later = t + 61_000 * 10;
  assert.equal(await homeStep(later), true);
  assert.equal(await homeStep(later + 30_000), false, "a second Home visit within a minute does not step");
});

test("homeStep leaves a first install alone, also with famili's Home on show: it would hold the screen's own import", async () => {
  const { rel } = fresh({ pre: true });
  resetHome();
  assert.equal(await fetchPreHome(), true, "famili's Home is on show");
  rel.reset();
  assert.equal(await homeStep(1_000_000), false);
  assert.deepEqual(rel.fetches, {}, "nothing was downloaded");
  resetHome();
});
