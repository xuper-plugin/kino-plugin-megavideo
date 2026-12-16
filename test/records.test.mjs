import { test } from "node:test";
import assert from "node:assert/strict";
import { createCipheriv, createHash, randomBytes } from "node:crypto";
import { gzipSync } from "node:zlib";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createKino } from "../sdk/kino-shim.mjs";
import { titleRecords, titleRecord, chunkChanges, applyServers } from "../src/catalog/records.js";
import { INDEX_URL, fetchIndex, readFile, openFile } from "../src/catalog/release.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const bytes = (o) => Buffer.byteLength(JSON.stringify(o), "utf8");

const PRE = [["https://cdn.a.test/", "cdn.a.test", null], ["https://cdn.b.test/v/", "cdn.b.test", "https://ref.test/"]];
const IMG = ["https://img.test/p/", "https://img.test/b/"];
const movie = { i: "100", k: "m", t: "Película Uno", o: "Movie One", y: 2020, tm: 11, im: "tt1", g: [10], p: [0, "a.jpg"], b: [1, "b.jpg"],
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

test("titleRecord: the same t: record titleRecords builds; a series whose keys shrink drops its stale key pages", () => {
  const [t] = titleRecords(base, series);
  const meta = { i: "200", ...t.data, e: "ignored", eb: 99 };
  const again = titleRecord(meta, { eb: 1, keys: ["1.1", "1.2"] });
  assert.deepEqual(again.records, [t]);
  assert.deepEqual(again.remove, []);
  const keys = [];
  for (let s = 1; s <= 20; s++) for (let e = 1; e <= 100; e++) keys.push(`${s}.${e}`);
  const big = titleRecord({ i: "400", k: "s", t: "Long" }, { eb: 9, keys });
  const n = big.records[0].data.n;
  assert.ok(n >= 2);
  assert.equal(big.records[0].data.e, undefined);
  assert.deepEqual(big.records.slice(1).map((x) => x.id), Array.from({ length: n }, (_, j) => `t:400:k${j}`));
  assert.deepEqual(big.records.slice(1).flatMap((x) => x.data.e.split(",")), keys);
  const small = titleRecord({ i: "400", k: "s", t: "Long" }, { eb: 1, keys: ["1.1"], pages: n });
  assert.equal(small.records.length, 1);
  assert.equal(small.records[0].data.e, "1.1");
  assert.deepEqual(small.remove, Array.from({ length: n }, (_, j) => `t:400:k${j}`));
  const fewer = titleRecord({ i: "400", k: "s", t: "Long" }, { eb: 5, keys: keys.slice(0, 700), pages: n });
  assert.ok(fewer.remove.length > 0);
  assert.deepEqual(fewer.remove, Array.from({ length: n - fewer.records[0].data.n }, (_, j) => `t:400:k${fewer.records[0].data.n + j}`));
  const mv = titleRecord({ i: "100", k: "m", t: "X" }, { vb: 2 });
  assert.deepEqual(mv.records[0].data, { k: "m", t: "X", vb: 2 });
});

test("malformed servers, rows and titles are skipped, never the whole title or chunk", () => {
  const stats = {};
  const bad = { i: "500", k: "m", t: "Bad", s: [[9, "x.m3u8", "L8"], "nope", [0, 5, "L8"], [0, "ok.m3u8", "L8"]] };
  const items = titleRecords(base, bad, stats);
  assert.deepEqual(items.map((x) => x.id), ["t:500", "v:500:0"]);
  assert.deepEqual(items[1].data.s.map((s) => s[0]), ["https://cdn.a.test/ok.m3u8"]);
  assert.equal(stats.skipped, 3);
  const eps = titleRecords(base, { i: "501", k: "s", t: "S", e: [[1, 1, [[7, "a", "L8"]]], [1, 2, [[0, "b", "L8"]]], "x"] }, stats);
  assert.equal(eps[0].data.e, "1.2");
  assert.deepEqual(titleRecords(base, { i: "502", k: "m", t: "None", s: [[9, "x", "L8"]] }), []);
  assert.deepEqual(titleRecords(base, null, stats), []);
  assert.deepEqual(titleRecords(base, { k: "m", t: "no id", s: [[0, "a", "L8"]] }), []);
  const ch = chunkChanges({ ...chunk, titles: [...chunk.titles, null], servers: [...chunk.servers, ["100", null, null, 9, "z", "L8", 1], "row", [null, null, null, 0, "z", "L8", 1], ["100", 1, null, 0, "z", "L8", 1]] });
  assert.equal(ch.titles.length, 1);
  assert.equal(ch.servers.length, 2);
  assert.equal(ch.skipped, 5);
  const blocks = titleRecords(base, movie).filter((x) => x.id.startsWith("v:"));
  const wrongKind = { titleId: "100", season: 1, episode: 1, url: "https://cdn.a.test/w", lang: "L", qmask: 8, kbps: null, referer: null, host: "cdn.a.test", alive: 1 };
  const r = applyServers(blocks, { titles: [], servers: [wrongKind] });
  assert.equal(r.skipped, 1);
  assert.equal(r.counts["100"], 1);
  assert.equal(r.write[0].data.s.length, 3);
});

test("no record passes 4096 bytes: a server too big alone is dropped and counted, a t: record is reduced", () => {
  const stats = {};
  const huge = "h".repeat(5000);
  const items = titleRecords(base, { i: "600", k: "m", t: "Huge", s: [[0, huge, "L8"], [0, "fine.m3u8", "L8"]] }, stats);
  assert.equal(stats.dropped, 1);
  assert.deepEqual(items.map((x) => x.id), ["t:600", "v:600:0"]);
  assert.equal(items[1].data.s.length, 1);
  const blocks = items.filter((x) => x.id.startsWith("v:"));
  const r = applyServers(blocks, { titles: [], servers: [{ titleId: "600", season: null, episode: null, url: "https://cdn.a.test/" + huge, lang: "L", qmask: 8, kbps: null, referer: null, host: "cdn.a.test", alive: 1 }] });
  assert.equal(r.dropped, 1);
  assert.equal(r.counts["600"], 1);
  const long = "ñ".repeat(1000);
  const keys = Array.from({ length: 300 }, (_, n) => `1.${n + 1}`);
  const t = titleRecord({ i: "700", k: "s", t: long, o: long, p: "https://img.test/" + long, b: "https://img.test/" + long, g: [15], y: 2001 }, { eb: 3, keys });
  for (const x of t.records) assert.ok(bytes(x.data) <= 4096, x.id);
  const d = t.records[0].data;
  assert.equal(d.e, undefined);
  assert.ok(d.n >= 1);
  assert.equal(d.b, undefined);
  assert.equal(d.t.length, 300);
  assert.ok(t.records[0].title.length <= 300);
  assert.deepEqual(t.records.slice(1).flatMap((x) => x.data.e.split(",")), keys);
  const m = titleRecord({ i: "701", k: "m", t: "M", o: long, p: "https://img.test/" + long, b: "https://img.test/" + long }, { vb: 1 });
  assert.ok(bytes(m.records[0].data) <= 4096);
  assert.equal(m.records[0].data.b, undefined);
  assert.equal(m.records[0].data.o, undefined);
  assert.ok(m.records[0].data.p);
});

test("applyServers: a chunk applied again after a cut adds nothing twice", () => {
  const many = { i: "300", k: "m", t: "Big", s: Array.from({ length: 120 }, (_, n) => [0, `file-${n}-${"z".repeat(30)}.m3u8`, "L8"]) };
  const blocks = titleRecords(base, many).filter((x) => x.id.startsWith("v:"));
  const dead = (i) => ({ titleId: "300", season: null, episode: null, url: `https://cdn.a.test/file-${i}-${"z".repeat(30)}.m3u8`, lang: "L", qmask: 8, kbps: null, referer: null, host: "cdn.a.test", alive: 0 });
  const ch = { titles: [], servers: Array.from({ length: 30 }, (_, i) => dead(i)) };
  const once = applyServers(blocks, ch);
  const cut = [once.write[0], ...blocks.slice(1)]; // the first repacked block written, the others still old
  const again = applyServers(cut, ch);
  assert.deepEqual(again.write, once.write);
  assert.equal(again.write.flatMap((x) => x.data.s).length, 90);
});

test("titleRecord keeps a year only when it is a number or a short text", () => {
  const ok = titleRecord({ i: "1", k: "m", t: "X", y: 2020 }, { vb: 1 }).records[0];
  assert.equal(ok.data.y, 2020);
  assert.equal(titleRecord({ i: "1", k: "m", t: "X", y: "2020" }, { vb: 1 }).records[0].data.y, "2020");
  const bad = titleRecord({ i: "1", k: "m", t: "X", y: "y".repeat(5000) }, { vb: 1 }).records[0];
  assert.equal(bad.data.y, undefined);
  assert.equal(bad.title, "X");
  assert.equal(titleRecord({ i: "1", k: "m", t: "X", y: { a: 1 } }, { vb: 1 }).records[0].data.y, undefined);
});

test("applyServers takes a new title's kind from `kinds`, not from its first change", () => {
  const sv = (season, episode, url) => ({ titleId: "900", season, episode, url, lang: "L", qmask: 8, kbps: null, referer: null, host: "cdn.a.test", alive: 1 });
  const r = applyServers([], { titles: [], servers: [sv(null, null, "https://cdn.a.test/m"), sv(1, 1, "https://cdn.a.test/e")] }, { 900: "s" });
  assert.deepEqual(r.write.map((x) => x.id), ["e:900:0"]);
  assert.deepEqual(r.keys["900"], ["1.1"]);
  assert.equal(r.skipped, 1);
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
  const fetchImpl = async (url) => String(url).startsWith("https://raw.githubusercontent.com/") ? new Response("not in this fake", { status: 404 }) : String(url).endsWith("index.json")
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

test("openFile lets go of the sealed body and the gzip before the unzip and the parse (a part's copies never pile up)", async () => {
  const manifest = JSON.parse(readFileSync(join(root, "kino-plugin.json"), "utf8"));
  const key = randomBytes(32);
  const s = sealed(base, key);
  const { kino } = createKino(manifest, {});
  const box = { body: s.body.toString("base64") };
  const seen = {};
  globalThis.kino = { ...kino, crypto: { ...kino.crypto,
    gunzip: (gz, o) => { seen.bodyAtGunzip = box.body; return kino.crypto.gunzip(gz, o); },
  } };
  const realParse = JSON.parse;
  JSON.parse = (text, ...r) => { if (seen.bodyAtGunzip !== undefined && seen.bodyAtParse === undefined) seen.bodyAtParse = box.body; return realParse(text, ...r); };
  try {
    assert.deepEqual(openFile({ sha256: s.sha256, iv: s.iv }, box, { key: key.toString("hex") }), base);
  } finally { JSON.parse = realParse; delete globalThis.kino; }
  assert.equal(seen.bodyAtGunzip, null, "the sealed body is dropped once decrypted");
  assert.equal(seen.bodyAtParse, null);
  assert.equal(box.body, null);
  // a plain string body still works (readFile, tests)
  globalThis.kino = kino;
  try { assert.deepEqual(openFile({ sha256: s.sha256, iv: s.iv }, s.body.toString("base64"), { key: key.toString("hex") }), base); }
  finally { delete globalThis.kino; }
});

test("the index is read with an 8 s timeout and a file with 15 s at most (a step fails cleanly inside Kino's 20 s)", async () => {
  const manifest = JSON.parse(readFileSync(join(root, "kino-plugin.json"), "utf8"));
  const key = randomBytes(32);
  const s = sealed(base, key);
  const fetchImpl = async (url) => String(url).startsWith("https://raw.githubusercontent.com/") ? new Response("not in this fake", { status: 404 }) : String(url).endsWith("index.json")
    ? new Response(JSON.stringify({ base: { id: 1 } }), { status: 200, headers: { "content-type": "application/json" } })
    : new Response(s.body, { status: 200, headers: { "content-type": "application/octet-stream" } });
  const { kino } = createKino(manifest, { fetchImpl });
  const asked = [];
  // the Release reads only (fetchRelease tries the `data` copy by raw first, with its own short limit: not served here)
  globalThis.kino = { ...kino, fetch: (url, o) => { if (!String(url).startsWith("https://raw.githubusercontent.com/")) asked.push([String(url).split("/").pop(), o && o.timeoutMs]); return kino.fetch(url, o); } };
  try {
    await fetchIndex();
    await fetchIndex({ timeoutMs: 4000 });
    await readFile({ url: "https://github.com/xuper-plugin/kino-plugin-megavideo/releases/download/catalog/f.json.gz.enc", sha256: s.sha256, iv: s.iv }, { key: key.toString("hex") });
  } finally { delete globalThis.kino; }
  assert.deepEqual(asked, [["index.json", 8000], ["index.json", 4000], ["f.json.gz.enc", 15000]]);
});

// ---- home rico: `ok` (verified) and the richer `g` ----

test("titleRecords: `ok` is kept as 1 (absent when not verified) and `g` whole", () => {
  const a = titleRecords(base, { ...movie, ok: 1, g: [1, 10, 11] });
  assert.equal(a[0].data.ok, 1);
  assert.deepEqual(a[0].data.g, [1, 10, 11]);
  assert.equal("g" in titleRecords(base, { ...movie, g: "Acción, Drama" })[0].data, false, "a text g (older data) is ignored");
  assert.deepEqual(titleRecords(base, { ...movie, g: [10, 10, 99, 15, 1, 2, 3] })[0].data.g, [10, 15, 1, 2, 3]);
  assert.equal("ok" in titleRecords(base, movie)[0].data, false);
  assert.equal("ok" in titleRecords(base, { ...movie, ok: 0 })[0].data, false);
  assert.equal(titleRecords(base, { ...movie, ok: true })[0].data.ok, 1);
});

test("titleRecord / chunkChanges carry `ok` too (a stored record's data is a valid meta)", () => {
  const { records } = titleRecord({ i: "5", k: "m", t: "X", ok: 1, g: [15] }, { vb: 1 });
  assert.equal(records[0].data.ok, 1);
  const again = titleRecord({ ...records[0].data, i: "5" }, { vb: 1 });
  assert.equal(again.records[0].data.ok, 1);
  const ch = chunkChanges({ ...chunk, titles: [{ i: "100", k: "m", t: "A", ok: 1 }, { i: "101", k: "m", t: "B" }] });
  assert.equal(ch.titles[0].ok, 1);
  assert.equal("ok" in ch.titles[1], false);
});
