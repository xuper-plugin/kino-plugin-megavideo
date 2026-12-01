// A stale-lists install (made by an older plugin) is installed again through Kino's setup: back to ready online, and offline it
// keeps the catalog it has instead of emptying it before the new base is in hand.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import { createKino } from "../sdk/kino-shim.mjs";
import { status } from "../src/catalog/sync.js";
import { setupStatus, setupRun } from "../src/plugin.js";
import { key, release } from "./helpers.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(readFileSync(join(root, "kino-plugin.json"), "utf8"));
const PRE = [["https://voe.test/e/", "voe.test", null]];
const IMG = ["https://img.test/p/"];
const mv = (n) => ({ i: String(n), k: "m", t: `Peli ${n}`, y: 2000, g: [15], p: [0, `${n}.jpg`], s: [[0, `m${n}`, "L8"]] });

let dir;
test.before(() => { dir = mkdtempSync(join(tmpdir(), "mv-reinstall-")); });
test.after(() => { delete globalThis.kino; rmSync(dir, { recursive: true, force: true }); });

function fresh() {
  const rel = release();
  const titles = [1, 2, 3, 4, 5].map(mv);
  const part = rel.put("base-1-part-00.json.gz.enc", { v: 1, type: "base", base: 1, part: 0, parts: 1, seq: 5, pre: PRE, img: IMG, titles }, { titles: titles.length });
  rel.setIndex({ schema: 1, cipher: "aes-256-gcm", head: 5, at: "2026-12-01T00:00:00Z", base: { id: 1, seq: 5, parts: [part] }, chunks: [], oldest: 5 });
  const { kino } = createKino(manifest, { fetchImpl: rel.fetchImpl, storageFile: join(dir, `s-${randomBytes(4).toString("hex")}.json`) });
  globalThis.kino = { ...kino, secret: () => key };
  return { kino, online: globalThis.kino };
}
const run = async () => { let r; for (let n = 0; n < 50; n++) { r = await setupRun(); if (r.done) break; } return r; };
const offline = (k) => { globalThis.kino = { ...k, secret: () => key, fetch: async () => { throw Object.assign(new Error("offline"), { code: "network" }); } }; };

test("setupRun takes an install with stale lists back to ready (online)", async () => {
  const { kino } = fresh();
  assert.equal((await run()).done, true);
  assert.deepEqual(await setupStatus(), { ready: true });
  const records = await kino.catalog.count();
  assert.ok(records >= 5);
  kino.storage.remove("listsV"); // what an install of an older plugin looks like
  assert.equal((await setupStatus()).ready, false);
  assert.equal((await run()).done, true);
  assert.deepEqual(await setupStatus(), { ready: true });
  assert.equal(kino.storage.get("listsV"), "3");
  assert.equal(await kino.catalog.count(), records, "the same records, installed again");
});

test("offline, a stale-lists install keeps its catalog; once online again it installs", async () => {
  const { kino } = fresh();
  await run();
  kino.storage.remove("listsV");
  const seq = kino.storage.get("seq");
  const before = await kino.catalog.count();
  assert.ok(before >= 5);
  offline(kino);
  await assert.rejects(setupRun(), (e) => typeof e.userMessage === "string");
  await assert.rejects(setupRun(), (e) => typeof e.userMessage === "string");
  assert.equal(await kino.catalog.count(), before, "the catalog is not emptied");
  assert.equal(kino.storage.get("seq"), seq, "its place is kept");
  assert.equal(status().importing, false, "no reinstall started");
  globalThis.kino = { ...kino, secret: () => key };
  assert.equal((await run()).done, true);
  assert.deepEqual(await setupStatus(), { ready: true });
  assert.equal(await kino.catalog.count(), before);
});
