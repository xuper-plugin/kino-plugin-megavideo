// Shared by the catalog tests: an encrypted fake release served through the kit's fetch.
import { createCipheriv, createHash, randomBytes } from "node:crypto";
import { gzipSync } from "node:zlib";
import { titleRecords, titleRecord, chunkChanges, applyServers } from "../src/catalog/records.js";
import { buildLists } from "../src/catalog/lists.js";
import { forgetTitles } from "../src/catalog/titlefile.js";

export const KEY = randomBytes(32);
export const key = KEY.toString("hex");
export const ROUTER = "https://router.xkplugins.site/";
export const RAW = "https://raw.githubusercontent.com/xuper-plugin/kino-plugin-megavideo/data/";
export const REL = "https://github.com/xuper-plugin/kino-plugin-megavideo/releases/download/catalog/";


export function seal(doc) {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", KEY, iv);
  const body = Buffer.concat([c.update(gzipSync(JSON.stringify(doc))), c.final(), c.getAuthTag()]);
  return { body, iv: iv.toString("hex"), sha256: createHash("sha256").update(body).digest("hex") };
}

/** One title's file as the publisher seals it: iv + ciphertext + tag, no hash (the index does not list it). */
export function sealTitle(doc) {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", KEY, iv);
  return Buffer.concat([iv, c.update(gzipSync(JSON.stringify(doc))), c.final(), c.getAuthTag()]);
}

const TITLE_PATH = (id) => `t/${String(Number(id) % 100).padStart(2, "0")}/${id}.enc`;
const isT = (r) => r.id[0] === "t";
const isBlock = (r) => r.id[0] === "v" || r.id[0] === "e";
const rowOf = (id, recs) => { const d = recs[0].data; return [id, d.k, d.g, d.ok, d.y, d.l]; };
/** The title's version: `sv` on its t: record and on block 0 of its file. */
const stamp = (recs, sv) => recs.map((r) => (isT(r) && /^t:\d+$/.test(r.id)) || (isBlock(r) && r.id.endsWith(":0")) ? { ...r, data: { ...r.data, sv } } : r);

/**
 * A release in memory, schema 3: its files by name (served by the router, raw and the Release), the title files (the router only), its index, and
 * how many times each name was fetched. `setIndex(ix)` takes the tests' v1 documents (index of `put` files: a base in parts,
 * chunks with titles and servers) and publishes them the way the publisher does: records through titleRecords, lists through
 * buildLists, one title file per title; `setIndexV3` publishes an index as it is.
 */
export function release() {
  forgetTitles(); // the title files' 10-minute floor belongs to one test
  const files = new Map(), titles = new Map(), docs = new Map(), sealed = new Map();
  const tamper = new Set(), down = new Set(); // down: "router" | "raw" | "rel"
  let fetches = {}, hits = [];
  let source = null, index = null, date = null;
  const fetchImpl = async (url) => {
    url = String(url);
    const host = url.startsWith(ROUTER) ? "router" : url.startsWith(RAW) ? "raw" : url.startsWith(REL) ? "rel" : null;
    // the `data` copy by raw (src/catalog/release.js fetchRelease) of the curated Home: not in this fake, every read falls back to the Release
    if (!host) return new Response("not in this fake", { status: 404 });
    const name = url.slice({ router: ROUTER, raw: RAW, rel: REL }[host].length);
    fetches[name] = (fetches[name] || 0) + 1;
    hits.push([host, name]);
    if (down.has(host)) return new Response("down", { status: 404 });
    if (name === "index-v3.json") {
      if (!index) return new Response("missing", { status: 404 });
      return new Response(JSON.stringify(index), { status: 200, headers: { "content-type": "application/json", ...(date ? { date } : {}) } });
    }
    let body = name.startsWith("t/") ? (host === "router" ? titles.get(name) : null) : files.get(name);
    if (!body) return new Response("missing", { status: 404 });
    if (tamper.has(name)) { body = Buffer.from(body); body[3] ^= 1; }
    return new Response(body, { status: 200, headers: { "content-type": "application/octet-stream" } });
  };
  /** A sealed file named by its content, as the publisher names them; the same document is the same file. */
  const file = (prefix, doc, extra = {}) => {
    const k = JSON.stringify(doc);
    if (!sealed.has(k)) sealed.set(k, seal(doc));
    const s = sealed.get(k);
    const name = `${prefix}-${s.sha256.slice(0, 12)}.enc`;
    files.set(name, s.body);
    return { name, sha256: s.sha256, iv: s.iv, bytes: s.body.length, ...extra };
  };
  const convert = (ix) => {
    const model = new Map(); // id -> the title's records (t:, key pages, blocks) as its file holds them
    const parts = ix.base.parts.map((p, n) => {
      const doc = docs.get(p.name), upsert = [];
      for (const t of doc.titles) {
        const recs = stamp(titleRecords(doc, t), 1);
        if (!recs.length) continue;
        model.set(String(t.i), recs);
        upsert.push(...recs.filter(isT));
      }
      return file(`v3-base-${ix.base.id}-part-${String(n).padStart(2, "0")}`, { v: 1, upsert, remove: [] }, { titles: upsert.filter((r) => /^t:\d+$/.test(r.id)).length });
    });
    const lists = file(`v3-lists`, { v: 1, seq: ix.base.seq, values: buildLists([...model].map(([id, recs]) => rowOf(id, recs))) });
    const chunks = [...(ix.chunks || [])].sort((a, b) => a.from - b.from).map((c) => {
      const ch = chunkChanges(docs.get(c.name));
      const metas = new Map(ch.titles.map((m) => [m.i, m]));
      const svs = new Map();
      for (const s of ch.servers) { if (!svs.has(s.titleId)) svs.set(s.titleId, []); svs.get(s.titleId).push(s); }
      const upsert = [], remove = [], summary = [];
      for (const id of new Set([...metas.keys(), ...svs.keys()])) {
        const old = model.get(id) || null, od = old && old[0].data;
        const meta = metas.get(id) || (od ? { ...od, i: id } : null);
        if (!meta) continue;
        const kind = od ? od.k : meta.k, series = kind === "s";
        const blocks = old ? old.filter(isBlock) : [];
        const res = applyServers(blocks, { servers: svs.get(id) || [] }, { [id]: kind });
        const touched = Object.prototype.hasOwnProperty.call(res.counts, id);
        const count = touched ? res.counts[id] : old ? Number(series ? od.eb : od.vb) : 0;
        const pages = od && od.n ? od.n : 0;
        if (!count) {
          if (!old) continue;
          remove.push(`t:${id}`, ...Array.from({ length: pages }, (_, j) => `t:${id}:k${j}`));
          summary.push([id]);
          model.delete(id);
          continue;
        }
        const gone = new Set(res.remove);
        const kept = new Map(blocks.filter((b) => !gone.has(b.id)).map((b) => [b.id, b]));
        for (const w of res.write) kept.set(w.id, w);
        const nb = [...kept.values()].sort((a, b) => Number(a.id.split(":")[2]) - Number(b.id.split(":")[2]));
        const keys = !series ? [] : touched ? res.keys[id] || [] : typeof od.e === "string" ? (od.e ? od.e.split(",") : []) : old.filter((r) => /:k\d+$/.test(r.id)).flatMap((r) => String(r.data.e).split(","));
        const t = titleRecord({ ...meta, i: id, k: kind }, series ? { eb: count, keys, pages } : { vb: count, pages });
        const recs = stamp([...t.records, ...nb], c.to);
        model.set(id, recs);
        upsert.push(...recs.filter(isT));
        remove.push(...t.remove);
        summary.push(rowOf(id, recs));
      }
      return file(`v3-chunk-${c.from}-${c.to}`, { v: 1, upsert, remove, summary }, { from: c.from, to: c.to });
    });
    for (const [id, recs] of model) titles.set(TITLE_PATH(id), sealTitle({ v: 1, i: id, sv: recs[0].data.sv, upsert: recs }));
    return {
      schema: 3, cipher: "aes-256-gcm", head: ix.head, at: ix.at, ...(ix.nextAt ? { nextAt: ix.nextAt } : {}), oldest: ix.oldest,
      base: { id: ix.base.id, seq: ix.base.seq, parts }, lists, chunks,
      ...(ix.home ? { home: ix.home } : {}), ...(ix.hosts ? { hosts: ix.hosts } : {}),
    };
  };
  return {
    fetchImpl, tamper, down, file,
    put(name, doc, extra = {}) { const s = seal(doc); files.set(name, s.body); docs.set(name, doc); return { name, url: REL + name, sha256: s.sha256, bytes: s.body.length, iv: s.iv, ...extra }; },
    setIndex(ix) { source = ix; index = ix ? convert(ix) : null; },
    setIndexV3(ix) { index = ix; },
    /** The index as the tests wrote it (the v1 documents' shape), to be changed and published again. */
    get index() { return source; },
    /** The schema-3 index the plugin reads. */
    get v3() { return index; },
    set date(v) { date = v; },
    get fetches() { return fetches; },
    get hits() { return hits; },
    reset() { fetches = {}; hits = []; },
  };
}

/** Genre codes (src/genres.js) from the names the tests read better with: gc("Anime, Acción") = [1, 10]. */
export const CODE = { Anime: 1, Dorama: 2, Doramas: 2, Documental: 3, Animados: 4, Donghua: 5, "Acción": 10, Aventura: 11, "Animación": 12, Comedia: 13, Crimen: 14, Drama: 15, Familia: 16, "Fantasía": 17, Historia: 18, Terror: 19, "Música": 20, Misterio: 21, Romance: 22 };
export const gc = (s) => String(s).split(",").map((x) => CODE[x.trim()]);
