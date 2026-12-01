import { test } from "node:test";
import assert from "node:assert/strict";
import { createCipheriv, createHash, randomBytes } from "node:crypto";
import { gzipSync } from "node:zlib";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createKino } from "../sdk/kino-shim.mjs";
import { titleRecords, chunkChanges, applyServers } from "../src/catalog/records.js";
import { INDEX_URL, fetchIndex, readFile } from "../src/catalog/release.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const bytes = (o) => Buffer.byteLength(JSON.stringify(o), "utf8");

const PRE = [["https://cdn.a.test/", "cdn.a.test", null], ["https://cdn.b.test/v/", "cdn.b.test", "https://ref.test/"]];
const IMG = ["https://img.test/p/", "https://img.test/b/"];
const movie = { i: "100", k: "m", t: "Película Uno", o: "Movie One", y: 2020, tm: 11, im: "tt1", g: "Acción", p: [0, "a.jpg"], b: [1, "b.jpg"],
  s: [[0, "x1.m3u8", "L8"], [1, "x2.mp4", "E4", 3200], [0, "x3.m3u8", "S2"]] };
const series = { i: "200", k: "s", t: "Serie Dos", y: 2019,
  e: [[1, 2, [[0, "s1e2.m3u8", "L8"]]], [1, 1, [[0, "s1e1.m3u8", "L8"], [1, "s1e1b.mp4", "E4", 1000]]]] };
const base = { v: 1, type: "base", base: 1, part: 0, parts: 1, seq: 10, pre: PRE, img: IMG, titles: [movie, series] };
const chunk = { v: 1, type: "chunk", n: 1, from: 11, to: 12, pre: [PRE[0]], img: [IMG[0]],
  titles: [{ i: "100", k: "m", t: "Película Uno (Remasterizada)", y: 2020, p: [0, "a2.jpg"] }],
  servers: [["100", null, null, 0, "x1.m3u8", "L8", 0], ["200", 1, 2, 0, "s1e2b.m3u8", "E8", 1, 2500]] };

test("titleRecords: a movie", () => {
  const items = titleRecords(base, movie);
  assert.deepEqual(items.map((x) => x.id), ["t:100", "v:100:0"]);
  const t = items[0];
  for (const w of ["Película Uno", "Movie One", "2020"]) assert.ok(t.title.includes(w), w);
  assert.equal(t.sort, 100);
  assert.equal(t.data.k, "m");
  assert.equal(t.data.p, "https://img.test/p/a.jpg");
  assert.equal(t.data.b, "https://img.test/b/b.jpg");
  assert.equal(t.data.tm, 11);
  assert.equal(t.data.vb, 1);
  assert.deepEqual(items[1].data.s[0], ["https://cdn.a.test/x1.m3u8", "L", 8, null, null, "cdn.a.test"]);
  assert.deepEqual(items[1].data.s[1], ["https://cdn.b.test/v/x2.mp4", "E", 4, 3200, "https://ref.test/", "cdn.b.test"]);
  assert.equal(items[1].data.s[2][2], 2);
});

test("titleRecords: a series in season/episode order", () => {
  const items = titleRecords(base, series);
  assert.deepEqual(items.map((x) => x.id), ["t:200", "e:200:0"]);
  assert.equal(items[0].data.eb, 1);
  assert.equal(items[0].data.e, "1.1,1.2");
  assert.deepEqual(Object.keys(items[1].data), ["1.1", "1.2"]);
  assert.equal(items[1].data["1.1"].length, 2);
});

test("titleRecords: nothing passes 4096 bytes", () => {
  const many = { i: "300", k: "m", t: "Big", s: Array.from({ length: 120 }, (_, n) => [n % 2, `file-${n}-${"z".repeat(30)}.m3u8`, "L8", 100 + n]) };
  const items = titleRecords(base, many);
  const vs = items.filter((x) => x.id.startsWith("v:300:"));
  assert.ok(vs.length > 1);
  assert.equal(items[0].data.vb, vs.length);
  assert.equal(vs.reduce((n, x) => n + x.data.s.length, 0), 120);
  for (const x of items) assert.ok(bytes(x.data) <= 4096, x.id);
  const eps = [];
  for (let s = 1; s <= 10; s++) for (let e = 1; e <= 100; e++) eps.push([s, e, [[0, `s${s}e${e}.m3u8`, "L8"]]]);
  const big = titleRecords(base, { i: "400", k: "s", t: "Long", e: eps });
  for (const x of big) assert.ok(bytes(x.data) <= 4096, x.id);
  assert.ok(big.length > 3);
  assert.equal(big[0].data.eb, big.filter((x) => x.id.startsWith("e:400:")).length);
});

test("chunkChanges + applyServers", () => {
  const ch = chunkChanges(chunk);
  assert.equal(ch.titles[0].t, "Película Uno (Remasterizada)");
  assert.equal(ch.titles[0].p, "https://img.test/p/a2.jpg");
  assert.deepEqual(ch.servers[0], { titleId: "100", season: null, episode: null, url: "https://cdn.a.test/x1.m3u8", lang: "L", qmask: 8, kbps: null, referer: null, host: "cdn.a.test", alive: 0 });
  assert.equal(ch.servers[1].kbps, 2500);
  const blocks = [...titleRecords(base, movie), ...titleRecords(base, series)].filter((x) => /^[ve]:/.test(x.id));
  const r = applyServers(blocks, ch);
  const mv = r.write.filter((x) => x.id.startsWith("v:100:")).flatMap((x) => x.data.s);
  assert.deepEqual(mv.map((s) => s[0]), ["https://cdn.b.test/v/x2.mp4", "https://cdn.a.test/x3.m3u8"]);
  const ep = r.write.filter((x) => x.id.startsWith("e:200:")).reduce((o, x) => { for (const [k, v] of Object.entries(x.data)) (o[k] ||= []).push(...v); return o; }, {});
  assert.equal(ep["1.2"].length, 2);
  assert.equal(ep["1.1"].length, 2);
  assert.deepEqual(r.remove, []);
});

test("applyServers removes emptied blocks", () => {
  const many = { i: "300", k: "m", t: "Big", s: Array.from({ length: 120 }, (_, n) => [0, `file-${n}-${"z".repeat(30)}.m3u8`, "L8"]) };
  const blocks = titleRecords(base, many).filter((x) => x.id.startsWith("v:"));
  const n = blocks.length;
  const dead = (i) => ({ titleId: "300", season: null, episode: null, url: `https://cdn.a.test/file-${i}-${"z".repeat(30)}.m3u8`, lang: "L", qmask: 8, kbps: null, referer: null, host: "cdn.a.test", alive: 0 });
  const r = applyServers(blocks, { titles: [], servers: Array.from({ length: 100 }, (_, i) => dead(i)) });
  assert.equal(r.write.length, 1);
  assert.equal(r.write[0].data.s.length, 20);
  assert.deepEqual(r.remove, Array.from({ length: n - 1 }, (_, i) => `v:300:${i + 1}`));
  const gone = applyServers(blocks, { titles: [], servers: Array.from({ length: 120 }, (_, i) => dead(i)) });
  assert.equal(gone.write.length, 0);
  assert.equal(gone.remove.length, n);
});

function sealed(doc, key) {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  const body = Buffer.concat([c.update(gzipSync(JSON.stringify(doc))), c.final(), c.getAuthTag()]);
  return { body, iv: iv.toString("hex"), sha256: createHash("sha256").update(body).digest("hex") };
}

test("readFile: verifies, decrypts, unzips; a changed byte is bad_hash without decrypting", async () => {
  const manifest = JSON.parse(readFileSync(join(root, "kino-plugin.json"), "utf8"));
  const key = randomBytes(32);
  const s = sealed(base, key);
  let served = s.body;
  const index = { schema: 1, cipher: "aes-256-gcm", head: 10, base: { id: 1 } };
  const fetchImpl = async (url) => String(url).endsWith("index.json")
    ? new Response(JSON.stringify(index), { status: 200, headers: { "content-type": "application/json" } })
    : new Response(served, { status: 200, headers: { "content-type": "application/octet-stream" } });
  const { kino } = createKino(manifest, { fetchImpl });
  let decrypts = 0;
  globalThis.kino = { ...kino, crypto: { ...kino.crypto, decrypt: (...a) => { decrypts++; return kino.crypto.decrypt(...a); } } };
  try {
    assert.match(INDEX_URL, /^https:\/\/github\.com\/xuper-plugin\/kino-plugin-megavideo\/releases\/download\/catalog\/index\.json$/);
    assert.deepEqual(await fetchIndex(), index);
    const file = { url: "https://github.com/xuper-plugin/kino-plugin-megavideo/releases/download/catalog/f.json.gz.enc", sha256: s.sha256, iv: s.iv };
    assert.deepEqual(await readFile(file, { key: key.toString("hex") }), base);
    assert.equal(decrypts, 1);
    served = Buffer.from(s.body); served[5] ^= 1;
    await assert.rejects(readFile(file, { key: key.toString("hex") }), (e) => e.code === "bad_hash" && e.message === "bad_hash");
    assert.equal(decrypts, 1);
  } finally { delete globalThis.kino; }
});
