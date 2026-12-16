// src/catalog/release.js fetchRelease: the `data` branch copy by raw.githubusercontent.com first (no github.com 302), the Release
// when raw fails; only the files famili publishes there (indexes, the sealed home, home-screen, colecciones, live), never a part.
import { test } from "node:test";
import assert from "node:assert/strict";

const { rawOf, fetchRelease } = await import("../src/catalog/release.js");
const REL = "https://github.com/xuper-plugin/kino-plugin-megavideo/releases/download/catalog/";
const RAW = "https://raw.githubusercontent.com/xuper-plugin/kino-plugin-megavideo/data/";

test("rawOf: the data copy of the published fixed-name files only", () => {
  for (const f of ["index.json", "index-v2.json", "home-3c15cefc99f8.json.gz.enc", "home-screen.json.gz"]) assert.equal(rawOf(REL + f), RAW + f);
  assert.equal(rawOf("https://github.com/xuper-plugin/kino-plugin-fylmotv/releases/download/live/live-tv.json.gz"),
    "https://raw.githubusercontent.com/xuper-plugin/kino-plugin-fylmotv/data/live-tv.json.gz");
  for (const f of ["v2-base-4-part-00.json.gz.enc", "chunk-3-18-19.json.gz.enc", "base-1-part-00.json.gz.enc"]) assert.equal(rawOf(REL + f), null, f);
  assert.equal(rawOf("https://example.com/index.json"), null);
  assert.equal(rawOf("https://github.com/otro/repo/releases/download/catalog/index.json"), null);
});

test("fetchRelease: raw answered → the Release is never asked; raw 404 or failing → the Release with what is left", async () => {
  const asked = [];
  const answer = (map) => { globalThis.kino = { fetch: async (u, o) => { asked.push([u, o.timeoutMs]); const a = map(u); if (a instanceof Error) throw a; return { ok: a >= 200 && a < 300, status: a }; } }; };
  try {
    answer(() => 200);
    assert.equal((await fetchRelease(REL + "index.json", { timeoutMs: 8000 })).status, 200);
    assert.deepEqual(asked, [[RAW + "index.json", 3000]]);
    for (const bad of [404, new Error("timeout")]) {
      asked.length = 0;
      answer((u) => (u.startsWith(RAW) ? bad : 200));
      assert.equal((await fetchRelease(REL + "index.json", { timeoutMs: 8000 })).status, 200);
      assert.deepEqual(asked.map((a) => a[0]), [RAW + "index.json", REL + "index.json"]);
      assert.ok(asked[1][1] <= 8000 && asked[1][1] >= 7000, "the Release gets what is left: " + asked[1][1]);
    }
    asked.length = 0;
    answer(() => 200);
    await fetchRelease(REL + "chunk-1.json.gz.enc", { timeoutMs: 15000 });
    assert.deepEqual(asked, [[REL + "chunk-1.json.gz.enc", 15000]], "a part goes straight to the Release");
  } finally { delete globalThis.kino; }
});
