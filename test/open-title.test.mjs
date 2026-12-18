// Opening and playing a title: its links come from its own file (src/catalog/titlefile.js), read when the title is opened.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createKino } from "../sdk/kino-shim.mjs";
import { key, sealTitle } from "./helpers.mjs";
import { details, episodes, resolve, prepare } from "../src/plugin.js";
import { status } from "../src/catalog/sync.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(readFileSync(join(root, "kino-plugin.json"), "utf8"));

const sv = (n) => [`https://h.test/c${n}`, "L", 8, null, null, "h.test"];
const rec = (id, data, title = "") => ({ id, title, sort: 0, data });
/** A movie's file (`s` is its list of copies) or a series' (`eps`: { "S.E": copies }), version `v`. */
function file(id, kind, v, body) {
  const p = kind === "s" ? "e" : "v", f = kind === "s" ? "eb" : "vb";
  const data = kind === "s" ? { ...body } : { s: body };
  return { v: 1, i: id, sv: v, upsert: [rec(`t:${id}`, { k: kind, t: `Title ${id}`, [f]: 1, sv: v, ...(kind === "s" ? { e: Object.keys(body).join(",") } : {}) }, `Title ${id}`), rec(`${p}:${id}:0`, { ...data, sv: v })] };
}
/** The same title as the index and an already downloaded file leave it. */
const local = (id, kind, v, body) => file(id, kind, v, body).upsert;

/**
 * A kino whose raw host serves `files` (id -> sealed bytes; `offline` makes every request fail) and whose resolver answers
 * `answers` (url -> "dead" | "timeout"); anything else plays.
 */
function setup(files = {}, { answers = {}, offline = false } = {}) {
  const hits = [], asked = [], played = [];
  const fetchImpl = async (url) => {
    hits.push(String(url));
    if (offline) throw Object.assign(new Error("off"), { code: "network" });
    const m = /\/t\/\d\d\/(\d+)\.enc$/.exec(String(url));
    const body = m ? files[m[1]] : null;
    return body ? new Response(body, { status: 200 }) : new Response("no", { status: 404 });
  };
  const { kino } = createKino(manifest, { fetchImpl, storageFile: join(tmpdir(), `ot-${Math.random().toString(36).slice(2)}.json`) });
  const plugins = { call: async (_alias, _call, arg) => {
    played.push(arg.url);
    const a = answers[arg.url];
    if (a === "timeout") throw Object.assign(new Error("slow"), { code: "timeout" });
    if (a === "dead") return { streams: [], error: "dead" };
    return { streams: [{ url: "https://cdn.test/" + arg.url.split("/").pop() + ".m3u8", kind: "hls" }] };
  } };
  globalThis.kino = { ...kino, secret: () => key, plugins };
  return { kino: globalThis.kino, hits, played, asked };
}
const hidden = (k) => (JSON.parse(k.storage.get("noCopy") || "[]")).map((x) => x[0]);

test("a Home title plays before the index is in, also while an import is running", async () => {
  const { hits } = setup({ 41: sealTitle(file("41", "m", 1, [sv(1)])) });
  assert.equal(status().ready, false, "no catalog at all, as in the middle of the first import");
  assert.equal((await resolve("m:41")).url, "https://cdn.test/c1.m3u8");
  assert.equal(hits.length, 1);
});

test("prepare downloads the file; resolve then makes no catalog request", async () => {
  const { hits } = setup({ 42: sealTitle(file("42", "m", 1, [sv(2)])) });
  assert.equal(await prepare("m:42"), undefined);
  assert.equal(hits.length, 1);
  await resolve("m:42");
  assert.equal(hits.length, 1);
  await prepare("s:42"); await prepare("zzz"); await prepare(undefined); await prepare("m:abc");
  assert.equal(hits.length, 1, "a series, a bad ref and a non-numeric id ask for nothing");
  const g = setup({ 43: sealTitle(file("43", "s", 1, { "1.1": [sv(3)] })) });
  await prepare("e:43:1:1");
  assert.equal(g.hits.length, 1);
  await prepare("c:m:44:0123abcd");
  assert.equal(g.hits.length, 2, "a copy ref names its title too");
});

test("the next episode of the same series makes no catalog request", async () => {
  const { hits } = setup({ 45: sealTitle(file("45", "s", 1, { "1.1": [sv(4)], "1.2": [sv(5)] })) });
  assert.equal((await resolve("e:45:1:1")).url, "https://cdn.test/c4.m3u8");
  assert.equal((await resolve("e:45:1:2")).url, "https://cdn.test/c5.m3u8");
  assert.equal(hits.length, 1);
});

test("a new episode in the index: listed, and playing it downloads the file", async () => {
  const { kino, hits } = setup({ 46: sealTitle(file("46", "s", 2, { "1.1": [sv(6)], "1.2": [sv(7)] })) });
  await kino.catalog.upsert(local("46", "s", 1, { "1.1": [sv(6)] })); // downloaded before
  await kino.catalog.upsert([rec("t:46", { k: "s", t: "Title 46", eb: 1, e: "1.1,1.2", sv: 2 }, "Title 46")]); // the index brings episode 2
  assert.deepEqual((await episodes("s:46")).episodes.map((e) => e.ref), ["e:46:1:1", "e:46:1:2"]);
  assert.equal(hits.length, 0);
  assert.equal((await resolve("e:46:1:2")).url, "https://cdn.test/c7.m3u8");
  assert.equal(hits.length, 1);
});

test("every copy dead: the file is read again and its new copy plays", async () => {
  const { kino, hits, played } = setup({ 47: sealTitle(file("47", "m", 2, [sv(8), sv(9)])) }, { answers: { [sv(1)[0]]: "dead", [sv(2)[0]]: "dead" } });
  await kino.catalog.upsert(local("47", "m", 1, [sv(1), sv(2)]));
  const r = await resolve("m:47");
  assert.equal(r.url, "https://cdn.test/c8.m3u8");
  assert.equal(hits.length, 1);
  assert.deepEqual(played, [sv(1)[0], sv(2)[0], sv(8)[0]], "the new copies only, once; the first round's are not tried again");
  assert.deepEqual(r.alternatives.map((a) => a.ref.slice(0, 7)), ["c:m:47:"]);
  assert.deepEqual(hidden(kino), []);
});

test("every copy dead and nothing new: one request, then none for 10 minutes; the index is not read", async () => {
  const dead = { [sv(1)[0]]: "dead", [sv(2)[0]]: "dead" };
  const { kino, hits, played } = setup({ 48: sealTitle(file("48", "m", 1, [sv(1), sv(2)])) }, { answers: dead });
  await kino.catalog.upsert(local("48", "m", 1, [sv(1), sv(2)]));
  await assert.rejects(resolve("m:48"), (e) => e.code === "not_found" && e.userMessage === "Este título no tiene una copia que cargue ahora.");
  assert.equal(hits.length, 1);
  assert.deepEqual(hidden(kino), ["48"], "the file was read and had nothing new: the phone is online and every copy is dead");
  await assert.rejects(resolve("m:48"), (e) => e.code === "not_found");
  assert.equal(hits.length, 1, "inside the 10 minutes there is no new request");
  assert.ok(hits.every((u) => /\/t\/\d\d\/48\.enc$/.test(u)), "no index read");
  assert.equal(played.length, 4);
});

test("a title downloaded just now is not hidden when every copy is dead (the floor answers kept: no proof)", async () => {
  const { kino, hits } = setup({ 49: sealTitle(file("49", "m", 1, [sv(1)])) }, { answers: { [sv(1)[0]]: "dead" } });
  await assert.rejects(resolve("m:49"), (e) => e.code === "not_found");
  assert.equal(hits.length, 1);
  assert.deepEqual(hidden(kino), []);
});

test("the dead copies of an older install, offline: not hidden", async () => {
  const { kino } = setup({}, { offline: true, answers: { [sv(1)[0]]: "dead" } });
  await kino.catalog.upsert([rec("t:50", { k: "m", t: "Old", vb: 1 }, "Old"), rec("v:50:0", { s: [sv(1)] })]);
  await assert.rejects(resolve("m:50"), (e) => e.code === "not_found");
  assert.deepEqual(hidden(kino), []);
});

test("offline: an older install's blocks play; with none, cantLoad and the title is not hidden", async () => {
  const { kino } = setup({}, { offline: true });
  await kino.catalog.upsert([rec("t:51", { k: "m", t: "Old", vb: 1 }, "Old"), rec("v:51:0", { s: [sv(1)] }), rec("t:52", { k: "m", t: "Empty", vb: 1 }, "Empty")]);
  assert.equal((await resolve("m:51")).url, "https://cdn.test/c1.m3u8");
  await assert.rejects(resolve("m:52"), (e) => e.code === "unavailable" && e.userMessage === "No pudimos cargar los enlaces de este título. Revisa tu conexión e inténtalo de nuevo.");
  assert.deepEqual(hidden(kino), []);
  await assert.rejects(resolve("m:999"), (e) => e.code === "unavailable" && /todavía se está importando/.test(e.userMessage), "a title nobody has, offline, while the catalog is not ready: as before");
});

test("details and episodes of a title the catalog lacks read its file first", async () => {
  const { hits } = setup({ 53: sealTitle(file("53", "s", 1, { "1.1": [sv(1)] })), 54: sealTitle(file("54", "m", 1, [sv(1)])) });
  assert.deepEqual((await episodes("s:53")).episodes.map((e) => e.ref), ["e:53:1:1"]);
  assert.equal((await details("m:54")).title, "Title 54");
  assert.equal(hits.length, 2);
});

test("no new copy and no download starts when the time left cannot cover it (resolve ends inside 20 s)", async () => {
  const { kino, hits } = setup({ 55: sealTitle(file("55", "m", 1, [sv(1)])) });
  await kino.catalog.upsert(local("55", "m", 1, Array.from({ length: 5 }, (_, n) => sv(n + 1))));
  const real = Date.now;
  let clock = real();
  Date.now = () => clock;
  const urls = [];
  globalThis.kino = { ...globalThis.kino, plugins: { call: async (_a, _c, arg) => { urls.push(arg.url); clock += 9000; throw Object.assign(new Error("slow"), { code: "timeout" }); } } };
  try { await assert.rejects(resolve("m:55"), (e) => e.code === "not_found"); } finally { Date.now = real; }
  assert.equal(urls.length, 2, "a third copy could end after 20 s");
  assert.equal(hits.length, 0, "2 s left: the forced read (4 s) does not start");
});
