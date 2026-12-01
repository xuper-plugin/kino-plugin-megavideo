// Keeping kino.catalog up to date with the catalog release: the same rule for every install (README "How the plugin
// keeps it"). Uses the global `kino` (kino.catalog, kino.storage with storageLarge).
//
// State in kino.storage (keys K below):
//   schema, baseId, seq       the base the catalog came from and the last change applied (seq set = a base finished)
//   index, indexAt            the last index read and when (read at most every 6 h by ensureFresh, or when there is none)
//   importBase, importPart,   the base import in flight: its id, the part and the title (cursor) it is at, and how many
//   importCursor, importTotal titles the whole base has (for the progress)
//   stash, stash.<j>          the part being imported as downloaded (sealed, base64) in pieces of 1.5 MB (a 4.5 MB part
//                             is 6 MB of base64: 4 values), so the part is downloaded once and each step opens it again
//                             (sha256, decrypt, gunzip, parse) from storage. Never the decrypted text: up to 14 MB, it
//                             would not fit beside the lists in 16 MB. If even the sealed body does not fit, nothing is
//                             stashed and each step downloads the part again.
//   recentM, recentS          title ids, newest (highest id) first; genres: { name: [ids, newest first] }; titles: count
//   dropped, skipped          servers too big for a record, and malformed rows or servers left out (diagnostics)
//
// A step is bounded: one download at most, then up to `batches` upserts of `batch` (500) records or BUDGET_MS of work.
// A title left with no server leaves kino.catalog (its t:, key pages and blocks) and the lists right away, in the chunk
// that removed its last server; if a later chunk gives it a server again, it comes back with that chunk's metadata.

import { fetchIndex, fetchFile, openFile, readFile } from "./release.js";
import { titleRecords, titleRecord, chunkChanges, applyServers } from "./records.js";

export const K = {
  schema: "schema", baseId: "baseId", seq: "seq", index: "index", indexAt: "indexAt",
  importBase: "importBase", importPart: "importPart", importCursor: "importCursor", importTotal: "importTotal",
  stash: "stash", recentM: "recentM", recentS: "recentS", genres: "genres", titles: "titles",
  dropped: "dropped", skipped: "skipped",
};

const BATCH = 500; // kino.catalog's most per upsert / get / remove
const BATCHES = 10; // upserts per step
const BUDGET_MS = 4000; // work per step once the part is open
const REFRESH_MS = 6 * 3600 * 1000;
const PIECE = 1500000; // characters per stash value (base64: bytes), under the 2 MB per value

const sGet = (k) => kino.storage.get(k);
const sSet = (k, v) => kino.storage.set(k, String(v));
const sDel = (k) => kino.storage.remove(k);
const int = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const fail = (code, message) => Object.assign(new Error(message || code), { code });
const say = (es, en) => (/^en/i.test(String(kino.lang || "")) ? en : es);

function parse(raw, fallback) {
  if (raw == null) return fallback;
  try { return JSON.parse(raw); } catch { return fallback; }
}

// ---- the index ----

function storedIndex() {
  const ix = parse(sGet(K.index), null);
  return ix && ix.base && Array.isArray(ix.base.parts) ? ix : null;
}

async function readIndex() {
  const ix = await fetchIndex();
  if (!ix || !Array.isArray(ix.base.parts)) return null;
  sSet(K.index, JSON.stringify(ix));
  sSet(K.indexAt, Date.now());
  return ix;
}

/** Reads the index at most every 6 h (now if `force`) and keeps it: `step` applies what it says is missing. */
export async function ensureFresh({ force = false } = {}) {
  const at = int(sGet(K.indexAt));
  if (!force && at && Date.now() - at < REFRESH_MS) return;
  await readIndex();
}

// ---- lists ----

const newest = (a, b) => int(b) - int(a) || (a < b ? 1 : a > b ? -1 : 0);
const genresOf = (g) => (typeof g === "string" ? g.split(",").map((s) => s.trim()).filter(Boolean) : []);

function loadLists() {
  const g = parse(sGet(K.genres), {});
  const set = (raw) => new Set(Array.isArray(raw) ? raw.map(String) : []);
  return {
    M: set(parse(sGet(K.recentM), [])),
    S: set(parse(sGet(K.recentS), [])),
    G: new Map(Object.entries(g && typeof g === "object" ? g : {}).map(([name, ids]) => [name, set(ids)])),
  };
}

function listAdd(L, id, kind, g) {
  (kind === "s" ? L.S : L.M).add(id);
  for (const name of genresOf(g)) {
    let s = L.G.get(name);
    if (!s) L.G.set(name, (s = new Set()));
    s.add(id);
  }
}

function listDrop(L, id) {
  L.M.delete(id);
  L.S.delete(id);
  for (const [name, s] of L.G) { s.delete(id); if (!s.size) L.G.delete(name); }
}

function saveLists(L) {
  sSet(K.recentM, JSON.stringify([...L.M].sort(newest)));
  sSet(K.recentS, JSON.stringify([...L.S].sort(newest)));
  const g = {};
  for (const name of [...L.G.keys()].sort()) g[name] = [...L.G.get(name)].sort(newest);
  sSet(K.genres, JSON.stringify(g));
  sSet(K.titles, L.M.size + L.S.size);
}

function tally(dropped, skipped) {
  if (dropped) sSet(K.dropped, int(sGet(K.dropped)) + dropped);
  if (skipped) sSet(K.skipped, int(sGet(K.skipped)) + skipped);
}

// ---- kino.catalog in batches ----

async function getAll(ids) {
  const out = [];
  for (let a = 0; a < ids.length; a += BATCH) out.push(...(await kino.catalog.get(ids.slice(a, a + BATCH))));
  return out;
}
async function upsertAll(items) {
  for (let a = 0; a < items.length; a += BATCH) await kino.catalog.upsert(items.slice(a, a + BATCH));
}
async function removeAll(ids) {
  for (let a = 0; a < ids.length; a += BATCH) await kino.catalog.remove(ids.slice(a, a + BATCH));
}

// ---- the part being imported, stashed sealed ----

function dropStash() {
  const st = parse(sGet(K.stash), null);
  sDel(K.stash);
  for (let j = 0; j < int(st && st.n); j++) sDel(`${K.stash}.${j}`);
}

function stashBody(sha, body) {
  dropStash();
  const n = Math.ceil(body.length / PIECE);
  try {
    sSet(K.stash, JSON.stringify({ sha: null, n })); // pieces named first, so a cut write is still dropped whole
    for (let j = 0; j < n; j++) sSet(`${K.stash}.${j}`, body.slice(j * PIECE, (j + 1) * PIECE));
    sSet(K.stash, JSON.stringify({ sha, n }));
  } catch {
    dropStash(); // storage full: the next step downloads the part again
  }
}

function stashedBody(sha) {
  const st = parse(sGet(K.stash), null);
  if (!st || !st.sha || st.sha !== sha) return null;
  let body = "";
  for (let j = 0; j < int(st.n); j++) {
    const piece = sGet(`${K.stash}.${j}`);
    if (typeof piece !== "string") return null;
    body += piece;
  }
  return body;
}

async function openPart(part, key) {
  const kept = stashedBody(part.sha256);
  if (kept != null) {
    try { return openFile(part, kept, { key }); } catch (e) { if (!e || e.code !== "bad_hash") throw e; }
    dropStash();
  }
  const body = await fetchFile(part);
  const doc = openFile(part, body, { key });
  stashBody(part.sha256, body);
  return doc;
}

// ---- the base ----

const titlesIn = (parts, upto) => parts.slice(0, upto).reduce((n, p) => n + int(p && p.titles), 0);

async function needsBase(ix) {
  const seq = sGet(K.seq);
  if (seq == null) return true; // no catalog yet
  if (sGet(K.schema) !== String(ix.schema)) return true;
  if (int(seq) + 1 < int(ix.oldest)) return true; // too far behind
  return (await kino.catalog.count()) === 0; // emptied (reset, or a damaged file Kino replaced)
}

/** A (re)install from the current base: kino.catalog and the lists cleared first. */
async function startBase(ix) {
  await kino.catalog.clear();
  dropStash();
  for (const k of [K.seq, K.baseId, K.schema, K.recentM, K.recentS, K.genres, K.titles]) sDel(k);
  sSet(K.importPart, 0);
  sSet(K.importCursor, 0);
  sSet(K.importTotal, titlesIn(ix.base.parts, ix.base.parts.length));
  sSet(K.importBase, ix.base.id);
}

function finishBase(ix) {
  sSet(K.seq, ix.base.seq);
  sSet(K.baseId, ix.base.id);
  sSet(K.schema, ix.schema);
  for (const k of [K.importBase, K.importPart, K.importCursor, K.importTotal]) sDel(k);
  dropStash();
}

async function importStep(ix, o) {
  const parts = ix.base.parts;
  const p = int(sGet(K.importPart));
  if (p < parts.length) {
    const doc = await openPart(parts[p], o.key);
    const titles = Array.isArray(doc.titles) ? doc.titles : [];
    let cursor = Math.min(int(sGet(K.importCursor)), titles.length);
    const stats = {};
    const L = loadLists();
    const t0 = Date.now();
    for (let n = 0; cursor < titles.length && n < o.batches && Date.now() - t0 < BUDGET_MS;) {
      const records = [], added = [];
      let j = cursor;
      for (; j < titles.length; j++) {
        const r = titleRecords(doc, titles[j], stats);
        if (records.length && records.length + r.length > o.batch) break;
        records.push(...r);
        if (r.length) added.push(titles[j]);
      }
      for (let a = 0; a < records.length; a += o.batch) { await kino.catalog.upsert(records.slice(a, a + o.batch)); n++; }
      for (const t of added) listAdd(L, String(t.i), t.k === "s" ? "s" : "m", t.g);
      cursor = j;
    }
    saveLists(L);
    tally(stats.dropped, stats.skipped);
    if (cursor < titles.length) {
      sSet(K.importCursor, cursor);
    } else {
      sSet(K.importCursor, 0); // before the part moves on: a cut here imports this part again, never skips the next
      sSet(K.importPart, p + 1);
      dropStash();
    }
    if (cursor < titles.length || p + 1 < parts.length) {
      const total = int(sGet(K.importTotal));
      const done = Math.min(total, titlesIn(parts, int(sGet(K.importPart))) + int(sGet(K.importCursor)));
      return { done: false, progress: total ? done / total : 0, label: say(`Importando el catálogo: ${done} de ${total} títulos`, `Importing the catalog: ${done} of ${total} titles`) };
    }
  }
  finishBase(ix);
  return chunksStatus(ix);
}

// ---- the chunks ----

function pending(ix) {
  const seq = int(sGet(K.seq));
  return (Array.isArray(ix.chunks) ? ix.chunks : [])
    .filter((c) => c && int(c.to) > seq)
    .sort((a, b) => int(a.from) - int(b.from) || int(a.to) - int(b.to));
}

function chunksStatus(ix) {
  const left = pending(ix).length;
  if (!left) return { done: true, progress: 1, label: say("Catálogo al día", "Catalog up to date") };
  const all = Array.isArray(ix.chunks) ? ix.chunks.length : left;
  return { done: false, progress: Math.max(0, (all - left) / all), label: say(`Aplicando cambios (faltan ${left})`, `Applying changes (${left} left)`) };
}

function storedKeys(d, id, pages) {
  if (typeof d.e === "string") return d.e ? d.e.split(",") : [];
  const out = [];
  for (let j = 0; j < int(d.n); j++) { const e = pages.get(`t:${id}:k${j}`); if (e) out.push(...String(e).split(",")); }
  return out;
}

/**
 * Applies one chunk whole. Its changes are absolute states, so applying it again (it overlaps seq, or a cut stopped it
 * halfway) gives the same catalog. Writes first, removals after, then the lists, then seq.
 */
async function applyChunk(c, o) {
  const ch = chunkChanges(await readFile(c, { key: o.key }));
  const metaById = new Map(ch.titles.map((m) => [m.i, m]));
  const ids = [...new Set([...ch.titles.map((m) => m.i), ...ch.servers.map((s) => s.titleId)])];
  const stored = new Map((await getAll(ids.map((i) => "t:" + i))).map((r) => [r.id.slice(2), r.data || {}]));
  // every stored block (and key page) of each touched title, as applyServers needs them all
  const blockIds = [], pageIds = [];
  for (const [id, d] of stored) {
    const series = d.k === "s";
    for (let n = 0; n < int(series ? d.eb : d.vb); n++) blockIds.push(`${series ? "e" : "v"}:${id}:${n}`);
    for (let j = 0; j < int(d.n); j++) pageIds.push(`t:${id}:k${j}`);
  }
  const blocks = await getAll(blockIds);
  const pages = new Map((await getAll(pageIds)).map((r) => [r.id, r.data && r.data.e]));
  const res = applyServers(blocks, ch);
  let write = res.write;
  const remove = [...res.remove];
  const L = loadLists();
  for (const id of ids) {
    const od = stored.get(id);
    const meta = metaById.get(id) || (od ? { ...od, i: id } : null);
    if (!meta) { // neither stored nor described: nothing to hang its servers on
      write = write.filter((r) => !r.id.startsWith(`v:${id}:`) && !r.id.startsWith(`e:${id}:`));
      continue;
    }
    const series = (od ? od.k : meta.k) === "s";
    const touched = Object.prototype.hasOwnProperty.call(res.counts, id);
    const count = touched ? res.counts[id] : od ? int(series ? od.eb : od.vb) : 0;
    const pagesBefore = od ? int(od.n) : 0;
    listDrop(L, id);
    if (!count) { // no server left: the title leaves kino.catalog and the lists
      if (od) { remove.push("t:" + id); for (let j = 0; j < pagesBefore; j++) remove.push(`t:${id}:k${j}`); }
      continue;
    }
    const keys = series ? (touched ? res.keys[id] || [] : storedKeys(od, id, pages)) : [];
    const t = titleRecord({ ...meta, i: id, k: series ? "s" : "m" }, series ? { eb: count, keys, pages: pagesBefore } : { vb: count, pages: pagesBefore });
    write.push(...t.records);
    remove.push(...t.remove);
    listAdd(L, id, series ? "s" : "m", meta.g);
  }
  await upsertAll(write);
  await removeAll(remove);
  saveLists(L);
  tally(res.dropped, ch.skipped + res.skipped);
  sSet(K.seq, Math.max(int(sGet(K.seq)), int(c.to)));
}

// ---- the step ----

/**
 * ONE bounded step towards an up-to-date catalog (setupRun and the screen call it until `done`). No catalog, another
 * schema or too far behind: the current base, part by part, `batch` records per upsert (resumable from kino.storage);
 * then the chunks with `to` > seq, one per step, in order. A file that fails (download_failed, bad_hash) throws and is
 * not applied; the index is dropped so the next step reads it again and downloads the file again.
 * @param {{key?:string, batch?:number, batches?:number}} [opts] key: hex AES key (tests); batch (≤ 500) and batches
 *   (upserts per step) bound the step.
 * @returns {Promise<{done:boolean, progress:number, label:string}>}
 */
export async function step(opts = {}) {
  const o = {
    key: opts.key,
    batch: Math.max(1, Math.min(BATCH, int(opts.batch) || BATCH)),
    batches: Math.max(1, int(opts.batches) || BATCHES),
  };
  const ix = storedIndex() || (await readIndex());
  if (!ix) throw fail("unavailable", "catalog index unavailable");
  try {
    const importing = sGet(K.importBase);
    if (importing != null ? importing !== String(ix.base.id) : await needsBase(ix)) await startBase(ix);
    if (sGet(K.importBase) != null) return await importStep(ix, o);
    const next = pending(ix)[0];
    if (next) await applyChunk(next, o);
    return chunksStatus(ix);
  } catch (e) {
    if (e && (e.code === "bad_hash" || e.code === "download_failed")) { sDel(K.index); sDel(K.indexAt); }
    throw e;
  }
}

/** Cheap and synchronous: ready = a base finished and no import in flight; cursor/total = titles of the import. */
export function status() {
  const importing = sGet(K.importBase) != null;
  let cursor = 0, total = 0;
  if (importing) {
    total = int(sGet(K.importTotal));
    const ix = storedIndex();
    const parts = ix && String(ix.base.id) === sGet(K.importBase) ? ix.base.parts : [];
    cursor = Math.min(total, titlesIn(parts, int(sGet(K.importPart))) + int(sGet(K.importCursor)));
  }
  return { ready: sGet(K.seq) != null && !importing, importing, cursor, total, titles: int(sGet(K.titles)) };
}
