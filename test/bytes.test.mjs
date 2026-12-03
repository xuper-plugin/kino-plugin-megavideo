// Files the resolver gives as byte parts (kind "bytes"): resolve() answers a plugin byte source, read() serves it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createCipheriv, createHash, randomBytes } from "node:crypto";
import { createKino } from "../sdk/kino-shim.mjs";
import { step } from "../src/catalog/sync.js";
import { key, release } from "./helpers.mjs";
import { resolve, read } from "../src/plugin.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(readFileSync(join(root, "kino-plugin.json"), "utf8"));

const MiB = 1024 * 1024;
const REF = "https://player.abyssplayer.com/";
const HEAD = 65536;
const SIZE = 3 * MiB + 300000;
const PLAIN = randomBytes(SIZE);
PLAIN.write("\0\0\0\x18ftypmp42", 0, "latin1");
const KEY = randomBytes(32), IV = randomBytes(16);
const ENC = Buffer.from(PLAIN);
createCipheriv("aes-256-ctr", KEY, IV).update(PLAIN.subarray(0, HEAD)).copy(ENC, 0);
const PART_URLS = [0, 1, 2, 3].map((i) => `https://cdn.abyss.test/v/part${i}`);
const BYTES = { parts: PART_URLS, partSize: MiB, size: SIZE, mime: "video/mp4", head: { length: HEAD, alg: "aes-256-ctr", key: KEY.toString("hex"), iv: IV.toString("hex") } };
const STREAM = { url: PART_URLS[0], kind: "bytes", quality: "720p", server: "abyss", referer: REF, headers: [{ name: "User-Agent", value: "UA/1" }], bytes: BYTES };
const TITLE = { i: "1", k: "m", t: "Peli", y: 2020, g: [15], p: [0, "1.jpg"], s: [[0, "aaa", "L8"], [1, "bbb", "L4"]] };
const PRE = [["https://voe.test/e/", "voe.test", null], ["https://mix.test/", "mix.test", null]];

let dir;
test.before(() => { dir = mkdtempSync(join(tmpdir(), "mv-bytes-")); });
test.after(() => { delete globalThis.kino; rmSync(dir, { recursive: true, force: true }); });

async function setup(streams) {
  const rel = release();
  const part = rel.put("base-1-part-00.json.gz.enc", { v: 1, type: "base", base: 1, part: 0, parts: 1, seq: 5, pre: PRE, img: ["https://img.test/p/", "https://img.test/b/"], titles: [TITLE] }, { titles: 1 });
  rel.setIndex({ schema: 1, cipher: "aes-256-gcm", head: 5, at: "2026-12-01T00:00:00Z", base: { id: 1, seq: 5, parts: [part] }, chunks: [], oldest: 5 });
  const log = [];
  const fetchImpl = async (url, init = {}) => {
    const u = String(url);
    if (!u.startsWith("https://cdn.abyss.test/")) return rel.fetchImpl(url, init);
    const h = new Headers(init.headers || {});
    log.push({ url: u, range: h.get("range") });
    if (h.get("referer") !== REF) return new Response("no", { status: 403 });
    const i = PART_URLS.indexOf(u);
    if (i < 0) return new Response("no", { status: 404 });
    const body = ENC.subarray(i * MiB, Math.min((i + 1) * MiB, SIZE));
    const m = /^bytes=(\d+)-(\d+)$/.exec(h.get("range") || "");
    if (!m) return new Response(body, { status: 200 });
    return new Response(body.subarray(Number(m[1]), Number(m[2]) + 1), { status: 206 });
  };
  const { kino } = createKino(manifest, { fetchImpl, storageFile: join(dir, `s-${randomBytes(4).toString("hex")}.json`), config: {} });
  globalThis.kino = { ...kino, plugins: { call: async () => ({ streams }) } };
  for (let n = 0; n < 500; n++) if ((await step({ key })).done) break;
  return { log };
}

const rd = async (handle, offset, length) => Buffer.from((await read({ handle, offset, length })).bytes, "base64");

test("resolve answers a plugin byte source with a short handle", async () => {
  await setup([STREAM]);
  const r = await resolve("m:1");
  assert.equal(r.stream, undefined);
  assert.equal(r.source, "plugin");
  assert.ok(r.handle.length >= 1 && r.handle.length <= 512);
  assert.equal(r.size, SIZE);
  assert.equal(r.mime, "video/mp4");
  assert.equal(r.url, undefined);
  assert.equal(r.headers, undefined);
});

test("read: the first MiB comes decrypted", async () => {
  await setup([STREAM]);
  const { handle } = await resolve("m:1");
  const b = await rd(handle, 0, MiB);
  assert.equal(b.length, MiB);
  assert.equal(b.subarray(4, 8).toString("latin1"), "ftyp");
  assert.ok(b.equals(PLAIN.subarray(0, MiB)));
});

test("read: inside a part, the fast path returns the CDN answer in one request", async () => {
  const { log } = await setup([STREAM]);
  const { handle } = await resolve("m:1");
  log.length = 0;
  const off = MiB + 4096 * 10;
  assert.ok((await rd(handle, off, 200000)).equals(PLAIN.subarray(off, off + 200000)));
  assert.equal(log.length, 1);
  assert.equal(log[0].url, PART_URLS[1]);
  assert.equal(log[0].range, "bytes=40960-240959");
});

test("read: across a part boundary", async () => {
  await setup([STREAM]);
  const { handle } = await resolve("m:1");
  const off = MiB - 4096 * 2;
  assert.ok((await rd(handle, off, 4096 * 6)).equals(PLAIN.subarray(off, off + 4096 * 6)));
  const off2 = MiB * 2 - 4096;
  assert.ok((await rd(handle, off2, MiB)).equals(PLAIN.subarray(off2, off2 + MiB)));
});

test("read: inside the head, and from the head into plain bytes", async () => {
  await setup([STREAM]);
  const { handle } = await resolve("m:1");
  assert.ok((await rd(handle, 4096, 8192)).equals(PLAIN.subarray(4096, 4096 + 8192)));
  assert.ok((await rd(handle, HEAD - 4096, 8192)).equals(PLAIN.subarray(HEAD - 4096, HEAD + 4096)));
});

test("read: near the end it returns fewer bytes, exactly to the end of the file", async () => {
  await setup([STREAM]);
  const { handle } = await resolve("m:1");
  const off = 3 * MiB;
  const b = await rd(handle, off, MiB);
  assert.equal(b.length, SIZE - off);
  assert.ok(b.equals(PLAIN.subarray(off)));
});

test("read: an unknown handle is not_found; a part that refuses is unavailable", async () => {
  await setup([STREAM]);
  await assert.rejects(() => read({ handle: "bf:0000000000000000", offset: 0, length: 4096 }), (e) => e.code === "not_found");
  await assert.rejects(() => read({ handle: "nope", offset: 0, length: 4096 }), (e) => e.code === "not_found");
  const { handle } = await resolve("m:1");
  const raw = JSON.parse(kino.storage.get(handle));
  raw.headers = {}; // no Referer: the CDN answers 403
  kino.storage.set(handle, JSON.stringify(raw));
  await assert.rejects(() => read({ handle, offset: MiB, length: 4096 }), (e) => e.code === "unavailable");
});

test("an invalid bytes stream falls back to the next plain stream", async () => {
  await setup([{ ...STREAM, bytes: { ...BYTES, parts: [] } }, { url: "https://cdn.test/plain.mp4", kind: "mp4" }]);
  const r = await resolve("m:1");
  assert.equal(r.url, "https://cdn.test/plain.mp4");
  assert.equal(r.source, undefined);
  await setup([{ ...STREAM, bytes: { ...BYTES, size: 0 } }]);
  await assert.rejects(() => resolve("m:1"));
});

test("storage keeps only the most recent descriptors", async () => {
  await setup([STREAM]);
  const { saveDescriptor } = await import("../src/bytes.js");
  for (let n = 0; n < 40; n++) saveDescriptor({ ...BYTES, parts: PART_URLS.map((u) => u + "?n=" + n), headers: {} });
  const keys = kino.storage.keys().filter((k) => k.startsWith("bf:") && k !== "bf:index");
  assert.equal(keys.length, 20);
});

// --- sora: part URLs computed, not listed ---
const md5 = Buffer.from(createHash("md5").update(Buffer.from([6, 5, 2, 8, 0, 0, 1, 8, 6])).digest("hex"), "latin1");
const SORA = { base: "https://cdn.abyss.test/s/", path: "/mp4/19848560/4/652800186/2097152/", key: md5.toString("hex"), iv: md5.subarray(0, 16).toString("hex") };
const token = (i) => {
  const c = createCipheriv("aes-256-ctr", md5, md5.subarray(0, 16));
  const inner = Buffer.concat([c.update(SORA.path + i, "utf8"), c.final()]).toString("base64").replace(/=/g, "");
  return Buffer.from(inner, "latin1").toString("base64").replace(/=/g, "");
};

test("sora: the real vector", async () => {
  const { partUrl } = await import("../src/bytes.js");
  await setup([STREAM]);
  assert.ok(partUrl({ sora: SORA }, 4).endsWith("RktzYnNDVHkxM0YwSXl6WWtrR1B1eVQwZlh4SkVwQUh3SE92ZXRDdHJVRG5NYkk"));
  assert.equal(token(4), "RktzYnNDVHkxM0YwSXl6WWtrR1B1eVQwZlh4SkVwQUh3SE92ZXRDdHJVRG5NYkk");
});

test("sora: a file of computed parts reads like the original", async () => {
  const rel = release();
  const part = rel.put("base-1-part-00.json.gz.enc", { v: 1, type: "base", base: 1, part: 0, parts: 1, seq: 5, pre: PRE, img: ["https://img.test/p/", "https://img.test/b/"], titles: [TITLE] }, { titles: 1 });
  rel.setIndex({ schema: 1, cipher: "aes-256-gcm", head: 5, at: "2026-12-01T00:00:00Z", base: { id: 1, seq: 5, parts: [part] }, chunks: [], oldest: 5 });
  const fetchImpl = async (url, init = {}) => {
    const u = String(url);
    if (!u.startsWith(SORA.base)) return rel.fetchImpl(url, init);
    const h = new Headers(init.headers || {});
    if (h.get("referer") !== REF) return new Response("no", { status: 403 });
    const i = [0, 1, 2, 3].find((n) => SORA.base + token(n) === u);
    if (i === undefined) return new Response("no", { status: 404 });
    const body = PLAIN.subarray(i * MiB, Math.min((i + 1) * MiB, SIZE));
    const m = /^bytes=(\d+)-(\d+)$/.exec(h.get("range") || "");
    return m ? new Response(body.subarray(Number(m[1]), Number(m[2]) + 1), { status: 206 }) : new Response(body, { status: 200 });
  };
  const { kino } = createKino(manifest, { fetchImpl, storageFile: join(dir, `s-${randomBytes(4).toString("hex")}.json`), config: {} });
  const sbytes = { parts: [], partSize: MiB, size: SIZE, mime: "video/mp4", sora: SORA };
  globalThis.kino = { ...kino, plugins: { call: async () => ({ streams: [{ ...STREAM, bytes: sbytes }] }) } };
  for (let n = 0; n < 500; n++) if ((await step({ key })).done) break;
  const r = await resolve("m:1");
  assert.equal(r.source, "plugin");
  assert.equal(r.size, SIZE);
  for (const [off, len] of [[0, 4096], [3 * MiB - 1000 > 0 ? MiB * 3 - MiB + 5000 : 0, 100000], [MiB - 2048, 4096 * 2], [MiB * 2 - 10, MiB + 20], [3 * MiB, MiB]]) {
    assert.ok((await rd(r.handle, off, len)).equals(PLAIN.subarray(off, Math.min(off + len, SIZE))), `read ${off}`);
  }
});

test("sora: an invalid one is rejected", async () => {
  const { cleanBytes } = await import("../src/bytes.js");
  const ok = { parts: [], partSize: MiB, size: SIZE, mime: "video/mp4", sora: SORA };
  assert.ok(cleanBytes(ok));
  assert.equal(cleanBytes({ ...ok, sora: { ...SORA, key: "zz" } }), null);
  assert.equal(cleanBytes({ ...ok, sora: { ...SORA, base: "ftp://x" } }), null);
  assert.equal(cleanBytes({ ...ok, sora: { ...SORA, path: "x".repeat(301) } }), null);
  assert.equal(cleanBytes({ ...ok, parts: PART_URLS }), null);
});
