// The resolver's subtitles reach the stream; copies rank preferred language, then Latino > Castellano > Subtitulado.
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
import { resolve } from "../src/plugin.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(readFileSync(join(root, "kino-plugin.json"), "utf8"));
const PRE = [["https://voe.test/e/", "voe.test", null], ["https://mix.test/", "mix.test", null]];
const IMG = ["https://img.test/p/", "https://img.test/b/"];

let dir;
test.before(() => { dir = mkdtempSync(join(tmpdir(), "mv-subs-")); });
test.after(() => { delete globalThis.kino; rmSync(dir, { recursive: true, force: true }); });

async function setup(s, answer, config = {}) {
  const rel = release();
  const titles = [{ i: "1", k: "m", t: "Peli", y: 2020, g: [15], p: [0, "1.jpg"], s }];
  const part = rel.put("base-1-part-00.json.gz.enc", { v: 1, type: "base", base: 1, part: 0, parts: 1, seq: 5, pre: PRE, img: IMG, titles }, { titles: 1 });
  rel.setIndex({ schema: 1, cipher: "aes-256-gcm", head: 5, at: "2026-12-01T00:00:00Z", base: { id: 1, seq: 5, parts: [part] }, chunks: [], oldest: 5 });
  const { kino } = createKino(manifest, { fetchImpl: rel.fetchImpl, storageFile: join(dir, `s-${randomBytes(4).toString("hex")}.json`), config });
  const calls = [];
  globalThis.kino = { ...kino, plugins: { call: async (a, c, arg) => { calls.push(arg.url); return answer || { streams: [{ url: "https://cdn.test/x.m3u8", kind: "hls" }] }; } } };
  for (let n = 0; n < 500; n++) if ((await step({ key })).done) break;
  return calls;
}

test("resolver subtitles reach the stream (only entries with lang and url)", async () => {
  const subs = [{ lang: "es", url: "https://s.test/es.vtt", format: "vtt" }, { lang: "en" }, { url: "https://s.test/x.vtt" }];
  await setup([[0, "aaa", "L8"]], { streams: [{ url: "https://cdn.test/x.m3u8", kind: "hls" }], subtitles: subs });
  assert.deepEqual((await resolve("m:1")).subtitles, [subs[0]]);
});

test("no subtitles from the resolver: no subtitles field", async () => {
  await setup([[0, "aaa", "L8"]]);
  assert.equal("subtitles" in (await resolve("m:1")), false);
});

test("preferred Latino: a faster Subtitulado copy goes after the Castellano one", async () => {
  const calls = await setup([[0, "sss", "S8", 900], [1, "eee", "E8", 100]], null, { audio: "L" });
  await resolve("m:1");
  assert.equal(calls[0], "https://mix.test/eee");
});
