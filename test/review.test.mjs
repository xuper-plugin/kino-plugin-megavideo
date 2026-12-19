// Fixes from the review of 0.3.0: the lists' version, the import's key, a step's deadline, g kept in a big record.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import { createKino } from "../sdk/kino-shim.mjs";
import { step, status, LISTS_V } from "../src/catalog/sync.js";
import { titleRecords } from "../src/catalog/records.js";
import { key, release } from "./helpers.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(readFileSync(join(root, "kino-plugin.json"), "utf8"));
const PRE = [["https://voe.test/e/", "voe.test", null]];
const IMG = ["https://img.test/p/"];
const mv = (i) => ({ i: String(i), k: "m", t: `Peli ${i}`, y: 2000, g: [15], p: [0, `${i}.jpg`], s: [[0, `m${i}`, "L8"]] });

let dir;
test.before(() => { dir = mkdtempSync(join(tmpdir(), "mv-review-")); });
test.after(() => { delete globalThis.kino; rmSync(dir, { recursive: true, force: true }); });

function fresh(parts = 2) {
  const rel = release();
  const files = Array.from({ length: parts }, (_, p) => rel.put(`base-1-part-0${p}.json.gz.enc`, { v: 1, type: "base", base: 1, part: p, parts, seq: 5, pre: PRE, img: IMG, titles: [mv(p * 10 + 1), mv(p * 10 + 2)] }, { titles: 2 }));
  rel.setIndex({ schema: 1, cipher: "aes-256-gcm", head: 5, at: "2026-12-01T00:00:00Z", base: { id: 1, seq: 5, parts: files }, chunks: [], oldest: 5 });
  const { kino } = createKino(manifest, { fetchImpl: rel.fetchImpl, storageFile: join(dir, `s-${randomBytes(4).toString("hex")}.json`) });
  const fetches = [];
  globalThis.kino = { ...kino, fetch: (u, o) => { fetches.push({ url: String(u), timeoutMs: o && o.timeoutMs }); return kino.fetch(u, o); } };
  return { rel, files, kino: globalThis.kino, fetches };
}
const finish = async () => { for (let n = 0; n < 100 && !status().ready; n++) await step({ key }); assert.equal(status().ready, true); };

test("a catalog whose lists were made by an older plugin (no marker) is installed again, in place", async () => {
  const { kino } = fresh();
  await finish();
  assert.equal(kino.storage.get("listsV"), String(LISTS_V));
  await step({ key }); // up to date: nothing to do
  assert.equal(status().importing, false);
  kino.storage.remove("listsV"); // what a 0.2.x install looks like
  await step({ key });
  assert.equal(status().importing, true, "the base starts again");
  assert.equal(status().ready, true, "over the catalog on hand: it is not cleared");
  assert.equal(status().usable, false, "but the stale lists draw no rows until the new ones and part 1 are in");
  for (let n = 0; n < 100 && status().importing; n++) await step({ key }); // ready all the time: the end is the import's end
  assert.equal(status().importing, false);
  assert.equal(kino.storage.get("listsV"), String(LISTS_V));
  assert.equal(JSON.parse(kino.storage.get("buckets")).m[1].length, 4, "the rows' lists are whole again");
});

test("the import is named by its base id and its parts' hashes: a base cut again under the same id starts over", async () => {
  const { rel, files } = fresh(2);
  await step({ key }); // downloads part 1: importing
  assert.equal(status().importing, true);
  const first = (await (async () => status())()).total;
  const again = rel.put("base-1-part-00.json.gz.enc", { v: 1, type: "base", base: 1, part: 0, parts: 2, seq: 5, pre: PRE, img: IMG, titles: [mv(41), mv(42), mv(43)] }, { titles: 3 });
  rel.setIndex({ ...rel.index, base: { id: 1, seq: 5, parts: [again, files[1]] } });
  globalThis.kino.storage.remove("nextRead");
  globalThis.kino.storage.set("refreshDue", "1");
  await step({ key });
  assert.equal(status().total, 5, "the new parts' titles, not the first cut's " + first);
  await finish();
  assert.equal(JSON.parse(globalThis.kino.storage.get("recentM")).includes("41"), true);
});

test("a step's deadline bounds its download and its work (a chained step, a read of the index before it)", async () => {
  const { fetches } = fresh(2);
  await step({ key, deadline: Date.now() + 8000 });
  const part = fetches.find((f) => f.url.includes("part-00"));
  assert.ok(part.timeoutMs <= 8000 && part.timeoutMs >= 3000, "download timeout " + part.timeoutMs);
  // an event already past its deadline still does one group, never a long run
  const t0 = Date.now();
  await step({ key, deadline: Date.now() + 100 });
  assert.ok(Date.now() - t0 < 2000);
});

test("a big record keeps its genre codes (the lists are rebuilt from them)", () => {
  const huge = "ñ".repeat(900);
  const t = { i: "7", k: "m", t: huge, o: huge, g: [1, 10], p: "x", s: [[0, "a", "L8"]] };
  const items = titleRecords({ pre: PRE, img: IMG }, { ...t, p: undefined });
  assert.deepEqual(items[0].data.g, [1, 10]);
});

import { setupStatus } from "../src/plugin.js";
test("a catalog the older plugin made is not ready for Kino's setup: it drives the migration", async () => {
  const { kino } = fresh();
  await finish();
  assert.deepEqual(await setupStatus(), { ready: true });
  kino.storage.remove("listsV");
  const s = await setupStatus();
  assert.equal(s.ready, false);
  assert.equal(status().usable, false);
});
