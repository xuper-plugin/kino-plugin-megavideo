// Keeping kino.catalog up to date with the catalog release: the same rule for every install (README "How the plugin
// keeps it"). Uses the global `kino` (kino.catalog, kino.storage with storageLarge).
//
// State in kino.storage (keys K below):
//   schema, baseId, seq       the base the catalog came from and the last change applied (seq set = a base finished)
//   index, indexAt            the last index read and when (read at most every 6 h by ensureFresh, or when there is none)
//   refreshDue                a read of the index owed (resolve had no time for it): the next ensureFresh or step reads it
//   noSpace                   the last step was refused for low free space (catalogLarge needs 500 MiB free)
//   home                      the curated Home rows (index.home, a small sealed file): { sha, at, rows: [{ r, ids }] }, <= 50 KB;
//                             read with the index, the last one stays when the file is missing or fails
//   listsV                    the lists' format the catalog was made with (LISTS_V)
//   importBase, importPart,   the base import in flight: its id and its parts' hashes, the part and the title (cursor) it is at, and how many
//   importCursor, importTotal titles the whole base has (for the progress)
//   chunkSha, chunkCursor,    the chunk being applied: its sha256, the title (cursor) it is at, and the ids its titles
//   chunkRemove               no longer need, kept before each write so a cut after the write still removes them
//   importJob, importFail     the native path (below): the Kino import job in flight {job, sha}; the last failure {sha, n, until} (retry backoff)
//   stash, stash.<j>          the file being applied (a base part or a chunk) as downloaded (sealed, base64) in pieces
//                             of 1.5 MB (a part of <= 1.2 MB sealed is <= 1.6 MB of base64: 2 values). A step that
//                             downloads only checks and keeps it; the next steps open it (sha256, decrypt, gunzip, parse)
//                             from storage. Never the decrypted text (<= ~3 MB, several times the sealed body). If even
//                             the sealed body does not fit, it is opened right away and downloaded again by the next step.
//   recentM, recentS          title ids, newest (highest id) first; genres: { code: [ids, newest first] } (each cut to
//                             GENRE_CAP: 2 MB is the most one value holds); titles: count
//   buckets, cats             what the tabs and rows are drawn from (lists.js): { key: [okIds, restIds] }, each part newest
//                             first and cut to CAP; cats: { m, s: how many movies and series, Anime: n, ... } so the tabs
//                             that have titles are known without reading the lists
//   facets, gnames            the Explorar screen's lists (lists.js): { key: [okIds, restIds] } by kind, year and language,
//                             each part cut to CAP_F; gnames: the 40 most populated genres (not categories)
//   dropped, skipped          servers too big for a record, and malformed rows or servers left out (diagnostics)
//
// A step is bounded: either one download (kept, not opened), or one open and then up to `batches` upsert calls of
// `batch` (500) records within BUDGET_MS. A chunk is written in calls of whole titles: a title's blocks, t: record and key
// pages go in ONE upsert call (one transaction in the app), its stale ids are removed right after, so a cut never leaves
// a title half rewritten. A title left with no server leaves kino.catalog (its t:, key pages and blocks) and the lists
// right away, in the chunk that removed its last server; if a later chunk gives it a server again, it comes back with
// that chunk's metadata.
//
// The native path (Kino 0.9.97+, kino.catalog.importFile, a schema-2 `index-v2.json` beside index.json): Kino downloads, checks,
// decrypts, inflates, parses and writes each base part or chunk itself (one importFile per file; the step polls importStatus) and
// returns a `summary` of [i, k, g, ok, y, l] per title (a chunk's [i] row: the title left), which listAdd/listDrop apply. A device
// that moves to it installs one fresh base. A file gone from the release or with a wrong hash marks the index owed (refreshDue).
// Without importFile, or without index-v2, everything below is the v1 path, unchanged.
//
// Who runs the steps: Kino's setup (setupRun) and the screen (the gate's ticks, then the catch-up timer behind the rows).
// There is no background job (Kino does not let a job write kino.catalog yet): besides the screen and setup, Kino's Home call
// (home(), homeStep in plugin.js) applies a short step at most once a minute; a chunk published while all of them are idle is applied the next time
// the screen is open (its catch-up) or setup runs; resolve only reads the index again (or marks the read due).

import { fetchIndex, fetchIndexV2, fetchFile, checkFile, openFile, FILE_TIMEOUT_MS } from "./release.js";
import { titleRecords, titleRecord, chunkChanges, applyServers } from "./records.js";
import { isCat, cleanHome, cleanLogos, CAP, CAP_F, genresOf, bucketKeys, facetKeys, newest } from "./lists.js";

export const K = {
  schema: "schema", baseId: "baseId", seq: "seq", index: "index", indexAt: "indexAt",
  importBase: "importBase", importPart: "importPart", importCursor: "importCursor", importTotal: "importTotal",
  chunkSha: "chunkSha", chunkCursor: "chunkCursor", chunkRemove: "chunkRemove",
  stash: "stash", recentM: "recentM", recentS: "recentS", genres: "genres", titles: "titles",
  dropped: "dropped", skipped: "skipped", refreshDue: "refreshDue", noSpace: "noSpace", buckets: "buckets", cats: "cats", facets: "facets", gnames: "gnames", listsV: "listsV", home: "home", homeTry: "homeTry",
  job: "importJob", jobFail: "importFail",
};

const BATCH = 500; // kino.catalog's most per upsert / get / remove
const BATCHES = 40; // upsert calls per step (the time budget usually ends it first)
const BUDGET_MS = 10000; // the whole step, from its very start, opening the stored file included (Kino gives a setup step 20 s)
// The lists' format: a catalog whose lists were made by an older plugin (no marker, or another number) is installed again.
export const LISTS_V = 3;
const SAFETY_MS = 2000; // a step's work ends this long before its deadline
const STEP_LIMIT_MS = 17000; // a download ends (or fails) by this long after the step's start: inside Kino's 20 s
const OPEN_ROOM_MS = 5000; // opening a kept part (read, decrypt, unzip, parse) is not started with less of the event than this left
const HOME_INDEX_MS = 30 * 60 * 1000; // the screen reads the index again after this (the heavy work keeps REFRESH_MS)
const HOME_LOGOS_RETRY_MS = 10 * 60 * 1000;
const MIN_FILE_MS = 3000; // the least time a download is given
const SLICE = 100; // chunk titles read from kino.catalog at a time
const SAVE_MS = 2000; // the lists and the cursor are written after the first group, then at most this often (and at the step's end)
const REFRESH_MS = 6 * 3600 * 1000;
const GENRE_CAP = 2000; // ids per genre in `genres` (a value is at most 2 MB, and a title now has up to 5 genres)
const HOME_RETRY_MS = 60000;
const HOME_TIMEOUT_MS = 4000; // the curated rows' own, small download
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

/** Kino offers kino.catalog.importFile (0.9.97+): files in a schema-2 index are imported by Kino, not by this plugin. */
const nativeOn = () => !!kino.catalog && typeof kino.catalog.importFile === "function";

function storedIndex() {
  const ix = parse(sGet(K.index), null);
  if (ix && ix.native && !nativeOn()) return null; // read through importFile (index-v2) by a Kino that had it: read again (index.json)
  return ix && ix.base && Array.isArray(ix.base.parts) ? ix : null;
}

/** famili's share of plays that worked per host in the last 14 days, `{ host: 0..1 }`; {} until an index names them. */
export function hostScores() {
  const h = storedIndex() && storedIndex().hosts;
  return h && typeof h === "object" && !Array.isArray(h) ? h : {};
}

async function readIndex(timeoutMs, key, { home = true, deadline = 0 } = {}) {
  const t = timeoutMs ? { timeoutMs } : undefined;
  const v2 = nativeOn() ? await fetchIndexV2(t) : null;
  // a device already on schema 2 never falls back to index.json (it would flip the schema and reinstall twice): the stored index stays
  if (!v2 && nativeOn() && (sGet(K.schema) === "2" || parse(sGet(K.index), null)?.native)) return null;
  const ix = v2 ? { ...v2, native: true } : await fetchIndex(t); // native: kept with the index, its files are Kino's import format
  if (!ix || !Array.isArray(ix.base.parts)) return null;
  sSet(K.index, JSON.stringify(ix));
  sSet(K.indexAt, Date.now());
  if (sGet(K.refreshDue) != null) sDel(K.refreshDue);
  if (home) await readHome(ix, key, deadline);
  return ix;
}

/** The curated Home rows named by the index (`home`): downloaded when they changed; an index without them, a failed download
 *  or a file that is not what it says leaves the last ones. Never throws. */
async function readHome(ix, key, deadline = 0) {
  const h = ix.home;
  if (!h || typeof h !== "object" || typeof h.url !== "string" || typeof h.sha256 !== "string") return;
  try {
    const have = parse(sGet(K.home), null);
    // (a copy kept by a plugin that did not keep the logos has the sha but no `logos`: read once more)
    if (have && have.sha === h.sha256 && have.logos && typeof have.logos === "object") return;
    // a failed try waits a minute before the next; the event's deadline (when given) bounds the download
    if (Date.now() - int(sGet(K.homeTry)) < HOME_RETRY_MS) return;
    const room = deadline ? deadline - SAFETY_MS - Date.now() : HOME_TIMEOUT_MS;
    if (room < 1500) return;
    sSet(K.homeTry, Date.now());
    const body = await fetchFile(h, { timeoutMs: Math.min(HOME_TIMEOUT_MS, room) });
    checkFile(h, body); // not the file the index names (a cut or wrong download): the catch below, tried again in a minute
    // from here on the file is the one the index names: if it cannot be opened (another key, not gzip, not JSON) or is not a
    // curated file, the last rows stay and its sha is remembered, so it is not downloaded again every minute
    let doc = null;
    try { doc = openFile(h, { body }, { key }); } catch { /* remembered below */ }
    const rows = doc ? cleanHome(doc) : null;
    // a valid file with no usable row is stored too (it says "none today")
    if (rows) sSet(K.home, JSON.stringify({ sha: h.sha256, at: Number(doc.at) || Date.now(), rows, logos: cleanLogos(doc) }));
    else sSet(K.home, JSON.stringify({ sha: h.sha256, at: have && have.at ? have.at : Date.now(), rows: have && Array.isArray(have.rows) ? have.rows : [], logos: have && have.logos ? have.logos : {} }));
    sDel(K.homeTry);
  } catch { /* the last ones stay; the next ensureFresh or step tries again */ }
}

/** An install made by an older plugin (its lists are stale) that the next step would install again: the stored index may name an old base. */
const reinstallDue = () => sGet(K.seq) != null && sGet(K.importBase) == null && sGet(K.listsV) !== String(LISTS_V);

/**
 * Reads the index at most every 6 h (now if `force`, or when a read is due) and keeps it: `step` applies what it says
 * is missing. Never throws for the network: false when the read failed (the stored index stays).
 * @param {{force?:boolean, timeoutMs?:number, key?:string, home?:boolean, deadline?:number}} [opts] home: false skips the curated rows' download (resolve); deadline: the event's end. key: hex AES key (tests). timeoutMs: the index read's own limit (at most 8 s).
 * @returns {Promise<boolean>}
 */
export async function ensureFresh({ force = false, timeoutMs = 0, key, home = true, deadline = 0 } = {}) {
  const at = int(sGet(K.indexAt));
  // The screen's own reads (home: true) also keep the curated rows near: the index is a ~7 KB read, so it is read again after 30
  // minutes, and at once (tried at most every 10 minutes) while the stored rows lack `logos` (a copy kept by an older plugin).
  const kept = home ? parse(sGet(K.home), null) : null;
  const logosOwed = !!kept && !kept.logos && Date.now() - int(sGet("homeLogosTry")) > HOME_LOGOS_RETRY_MS;
  if (logosOwed) sSet("homeLogosTry", Date.now());
  const maxAge = home ? Math.min(REFRESH_MS, HOME_INDEX_MS) : REFRESH_MS;
  if (!force && sGet(K.refreshDue) == null && !reinstallDue() && !logosOwed && at && Date.now() - at < maxAge) {
    // the index is fresh, but the curated rows it names may still be owed (a failed download, or resolve skipped it)
    if (home) { const ix = storedIndex(); if (ix) await readHome(ix, key, deadline); }
    return true;
  }
  return (await readIndex(timeoutMs, key, { home, deadline })) != null;
}

/** The index is owed a read (resolve had no time left for it): the next ensureFresh or step reads it. */
export function markRefreshDue() {
  sSet(K.refreshDue, 1);
}

/**
 * "Recargar todo": the catalog is installed again from the current base, through the stale-lists path (the live index is read
 * first, and the catalog on hand stays until the new base's first part is downloaded: offline nothing is lost).
 */
export function requestReinstall() {
  sDel(K.listsV);
  sSet(K.refreshDue, 1);
}

// ---- lists ----

function loadLists() {
  const g = parse(sGet(K.genres), {});
  const set = (raw) => new Set(Array.isArray(raw) ? raw.map(String) : []);
  const b = parse(sGet(K.buckets), {});
  const f = parse(sGet(K.facets), {});
  return {
    M: set(parse(sGet(K.recentM), [])),
    S: set(parse(sGet(K.recentS), [])),
    G: new Map(Object.entries(g && typeof g === "object" ? g : {}).map(([name, ids]) => [name, set(ids)])),
    B: new Map(Object.entries(b && typeof b === "object" ? b : {}).map(([key, v]) => [key, { o: set(v && v[0]), r: set(v && v[1]) }])),
    F: new Map(Object.entries(f && typeof f === "object" ? f : {}).map(([key, v]) => [key, { o: set(v && v[0]), r: set(v && v[1]) }])),
  };
}

/** `ok`: the title has a server verified lately (its ids go in the ok part of each bucket). */
function listAdd(L, id, kind, g, ok, y, l) {
  (kind === "s" ? L.S : L.M).add(id);
  for (const code of genresOf(g)) {
    const name = String(code); // `genres` is keyed by the genre's code
    let s = L.G.get(name);
    if (!s) L.G.set(name, (s = new Set()));
    s.add(id);
  }
  for (const key of bucketKeys(kind === "s" ? "s" : "m", g)) {
    let b = L.B.get(key);
    if (!b) L.B.set(key, (b = { o: new Set(), r: new Set() }));
    (ok ? b.o : b.r).add(id);
  }
  for (const key of facetKeys(kind === "s" ? "s" : "m", y, l)) {
    let b = L.F.get(key);
    if (!b) L.F.set(key, (b = { o: new Set(), r: new Set() }));
    (ok ? b.o : b.r).add(id);
  }
}

function listDrop(L, id) {
  L.M.delete(id);
  L.S.delete(id);
  for (const [name, s] of L.G) { s.delete(id); if (!s.size) L.G.delete(name); }
  for (const [key, b] of L.B) { b.o.delete(id); b.r.delete(id); if (!b.o.size && !b.r.size) L.B.delete(key); }
  for (const [key, b] of L.F) { b.o.delete(id); b.r.delete(id); if (!b.o.size && !b.r.size) L.F.delete(key); }
}

function saveLists(L) {
  sSet(K.recentM, JSON.stringify([...L.M].sort(newest)));
  sSet(K.recentS, JSON.stringify([...L.S].sort(newest)));
  const g = {};
  for (const name of [...L.G.keys()].sort()) g[name] = [...L.G.get(name)].sort(newest).slice(0, GENRE_CAP);
  sSet(K.genres, JSON.stringify(g));
  const b = {}, cats = { m: L.M.size, s: L.S.size };
  for (const key of [...L.B.keys()].sort()) {
    const v = L.B.get(key);
    const part = (s) => [...s].sort(newest).slice(0, CAP);
    b[key] = [part(v.o), part(v.r)];
    // the sets hold what the cut left out only until the next load: keep them as small as what is saved
    v.o = new Set(b[key][0]);
    v.r = new Set(b[key][1]);
    const c = /^([^:/]+):[ms]$/.exec(key);
    if (c && isCat(Number(c[1]))) cats[c[1]] = (cats[c[1]] || 0) + b[key][0].length + b[key][1].length;
  }
  sSet(K.buckets, JSON.stringify(b));
  const f = {};
  for (const key of [...L.F.keys()].sort()) {
    const v = L.F.get(key);
    f[key] = [[...v.o].sort(newest).slice(0, CAP_F), [...v.r].sort(newest).slice(0, CAP_F)];
    v.o = new Set(f[key][0]);
    v.r = new Set(f[key][1]);
  }
  sSet(K.facets, JSON.stringify(f));
  sSet(K.gnames, JSON.stringify([...L.G].filter(([n]) => !isCat(Number(n))).sort((a, c) => c[1].size - a[1].size || Number(a[0]) - Number(c[0])).slice(0, 40).map(([n]) => Number(n))));
  sSet(K.cats, JSON.stringify(cats));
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
/**
 * kino.catalog.upsert; Kino's refusal for low free space (code limit, its message naming free space: catalogLarge needs
 * 500 MiB) is `no_space`. Any other limit (a full catalog) or too_large is a real failure and passes as it is.
 */
async function upsert(records) {
  try { await kino.catalog.upsert(records); } catch (e) {
    if (e && e.code === "limit" && /free space/i.test(String(e.message || ""))) throw fail("no_space", String(e.message));
    throw e;
  }
}
async function removeAll(ids) {
  for (let a = 0; a < ids.length; a += BATCH) await kino.catalog.remove(ids.slice(a, a + BATCH));
}

// ---- the file being applied, kept sealed ----

// The file being applied, parsed, kept between steps (one open per part, not one per step). Kino keeps a plugin's runtime
// between calls (5 minutes idle) but discards it on a timeout or memory pressure: this is only a cache, the stash is the truth.
let held = null; // { sha, doc, stashed }

function dropStash() {
  held = null;
  const st = parse(sGet(K.stash), null);
  sDel(K.stash);
  for (let j = 0; j < int(st && st.n); j++) sDel(`${K.stash}.${j}`);
}

/** Keeps a checked sealed body; false when it does not fit in storage. */
function stashBody(sha, body) {
  dropStash();
  const n = Math.ceil(body.length / PIECE);
  try {
    sSet(K.stash, JSON.stringify({ sha: null, n })); // pieces named first, so a cut write is still dropped whole
    for (let j = 0; j < n; j++) sSet(`${K.stash}.${j}`, body.slice(j * PIECE, (j + 1) * PIECE));
    sSet(K.stash, JSON.stringify({ sha, n }));
    return true;
  } catch {
    dropStash();
    return false;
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

/**
 * The file opened from storage; null when this step downloaded it, checked it and kept it (the next step opens it), so
 * a slow download never shares a step with the work. A file that does not fit in storage is opened right away.
 */
async function openKept(file, o) {
  if (held && held.sha === file.sha256) {
    const st = parse(sGet(K.stash), null);
    if (!held.stashed || (st && st.sha === file.sha256)) return held.doc;
    held = null;
  }
  const keep = (doc, stashed) => { held = { sha: file.sha256, doc, stashed }; return doc; };
  // the body goes to openFile in a box, so no variable here keeps it alive while it is decrypted, unzipped and parsed
  // too little of the event left (a slow index read took it): the part stays kept and the next event opens it
  if (o.deadline - Date.now() < OPEN_ROOM_MS && parse(sGet(K.stash), null)?.sha === file.sha256) return null;
  const kept = { body: stashedBody(file.sha256) };
  if (kept.body != null) {
    try { return keep(openFile(file, kept, { key: o.key }), true); } catch (e) { if (!e || e.code !== "bad_hash") throw e; }
    dropStash();
  }
  const left = o.deadline - Date.now();
  const d0 = Date.now();
  const got = { body: await fetchFile(file, { timeoutMs: Math.max(MIN_FILE_MS, Math.min(FILE_TIMEOUT_MS, left)) }) };
  o.m.download += Date.now() - d0;
  checkFile(file, /** @type {string} */ (got.body));
  if (stashBody(file.sha256, /** @type {string} */ (got.body))) return null;
  return keep(openFile(file, got, { key: o.key }), false);
}

// ---- the base ----

/** What names the import in flight: the base's id and its parts' hashes (a base cut again under the same id is another import). */
const baseKey = (ix) => `${ix.base.id}:${ix.base.parts.map((p) => String((p && p.sha256) || "").slice(0, 8)).join(".")}`;

const titlesIn = (parts, upto) => parts.slice(0, upto).reduce((n, p) => n + int(p && p.titles), 0);

async function needsBase(ix) {
  const seq = sGet(K.seq);
  if (seq == null) return true; // no catalog yet
  if (sGet(K.listsV) !== String(LISTS_V)) return true; // its lists were made by an older plugin (0.2.x): the rows need them whole
  if (sGet(K.schema) !== String(ix.schema)) return true;
  // Too far behind, only when the current base is ahead of us: a release whose oldest change is past its own base
  // (oldest > base.seq + 1) cannot be caught up by installing that base again (it would reinstall forever), so the
  // install keeps its catalog and applies the chunks there are.
  if (int(seq) + 1 < int(ix.oldest) && int(seq) < int(ix.base.seq)) return true;
  return (await kino.catalog.count()) === 0; // emptied (reset, or a damaged file Kino replaced)
}

/** A (re)install from the current base: kino.catalog and the lists cleared first (the first part's file, if in hand, is kept). */
async function startBase(ix) {
  await kino.catalog.clear();
  const first = ix.base.parts[0];
  const st = parse(sGet(K.stash), null);
  if (!(first && ((held && held.sha === first.sha256) || (st && st.sha === first.sha256)))) dropStash();
  for (const k of [K.seq, K.baseId, K.schema, K.recentM, K.recentS, K.genres, K.buckets, K.cats, K.facets, K.gnames, K.titles, K.chunkSha, K.chunkCursor, K.chunkRemove]) sDel(k);
  sDel(K.job);
  sSet(K.importPart, 0);
  sSet(K.importCursor, 0);
  sSet(K.importTotal, titlesIn(ix.base.parts, ix.base.parts.length));
  sSet(K.importBase, baseKey(ix));
}

function finishBase(ix) {
  sSet(K.seq, ix.base.seq);
  sSet(K.baseId, ix.base.id);
  sSet(K.listsV, LISTS_V);
  sSet(K.schema, ix.schema);
  for (const k of [K.importBase, K.importPart, K.importCursor, K.importTotal]) sDel(k);
  dropStash();
}

/** The import's progress; its label says what the next step does: download part k, or import more titles. */
function importProgress(parts) {
  const total = int(sGet(K.importTotal));
  const p = int(sGet(K.importPart));
  const done = Math.min(total, titlesIn(parts, p) + int(sGet(K.importCursor)));
  const st = parse(sGet(K.stash), null);
  const label = p < parts.length && !(st && st.sha && parts[p] && st.sha === parts[p].sha256)
    ? say(`Descargando parte ${p + 1} de ${parts.length}`, `Downloading part ${p + 1} of ${parts.length}`)
    : say(`Importando el catálogo: ${done} de ${total} títulos`, `Importing the catalog: ${done} of ${total} titles`);
  return { done: false, progress: total ? done / total : 0, label };
}

async function importStep(ix, o) {
  const parts = ix.base.parts;
  const p = int(sGet(K.importPart));
  if (p < parts.length) {
    const w0 = Date.now();
    const doc = await openKept(parts[p], o);
    o.m.open += Date.now() - w0;
    if (!doc) return importProgress(parts); // downloaded and kept: imported from the next step on
    const titles = Array.isArray(doc.titles) ? doc.titles : [];
    let cursor = Math.min(int(sGet(K.importCursor)), titles.length);
    const L = loadLists();
    let savedAt = 0, saved = cursor, unsaved = { dropped: 0, skipped: 0 };
    const save = () => { // the lists, the counts and the cursor go together: a cut redoes the groups after the last save, never skips
      const s0 = Date.now();
      saveLists(L);
      o.m.save += Date.now() - s0;
      tally(unsaved.dropped, unsaved.skipped);
      unsaved = { dropped: 0, skipped: 0 };
      sSet(K.importCursor, cursor);
      saved = cursor;
      savedAt = Date.now();
    };
    // the first group always runs (a slow open must not leave a step with no progress); then the step's own budget
    for (let n = 0; cursor < titles.length && (n === 0 || (n < o.batches && Date.now() < o.end));) {
      const stats = {};
      const b0 = Date.now();
      const records = [], added = [];
      let j = cursor;
      for (; j < titles.length; j++) {
        const r = titleRecords(doc, titles[j], stats);
        if (records.length && records.length + r.length > o.batch) break;
        records.push(...r);
        if (r.length) added.push(titles[j]);
      }
      const u0 = Date.now();
      o.m.build += u0 - b0;
      for (let a = 0; a < records.length; a += o.batch) { await upsert(records.slice(a, a + o.batch)); n++; o.m.calls++; }
      o.m.upsert += Date.now() - u0;
      o.m.records += records.length;
      for (const t of added) listAdd(L, String(t.i), t.k === "s" ? "s" : "m", t.g, t.ok, t.y, t.l);
      cursor = j;
      unsaved.dropped += stats.dropped || 0;
      unsaved.skipped += stats.skipped || 0;
      if (!savedAt || Date.now() - savedAt >= SAVE_MS) save();
    }
    if (cursor !== saved) save();
    if (cursor >= titles.length) {
      sSet(K.importCursor, 0); // before the part moves on: a cut here imports this part again, never skips the next
      sSet(K.importPart, p + 1);
      dropStash();
    }
    if (cursor < titles.length || p + 1 < parts.length) return importProgress(parts);
  }
  finishBase(ix);
  return chunksStatus(ix);
}

// ---- files imported by Kino (schema-2 index + kino.catalog.importFile) ----

const BACKOFF_MS = 5000; // a failed import waits this, doubling per failure up to BACKOFF_MAX_MS
const BACKOFF_MAX_MS = 300000;
const BUSY_MS = 3000;

/** Applies an import's summary, `[i, k, g, ok, y, l]` per title (listAdd's arguments), to the lists. */
function applySummary(summary, drop) {
  const L = loadLists();
  for (const t of Array.isArray(summary) ? summary : []) {
    if (!Array.isArray(t)) continue;
    const id = String(t[0]);
    if (drop) listDrop(L, id);
    if (t.length === 1) continue; // a chunk's [i] row: the title left the catalog
    listAdd(L, id, t[1] === "s" ? "s" : "m", t[2], t[3], t[4], t[5]);
  }
  saveLists(L);
}

/** A failed (or refused) import: its job is forgotten and the next try waits (cancelled: none; busy: a little). Throws real failures. */
function importFailed(file, e, o) {
  sDel(K.job);
  const code = e && e.code;
  if (code === "cancelled") return; // clear/update cancelled it: the next step starts it again
  const had = parse(sGet(K.jobFail), null);
  const n = code === "busy" ? (had && had.sha === file.sha256 ? int(had.n) : 0) : (had && had.sha === file.sha256 ? int(had.n) : 0) + 1;
  const wait = code === "busy" ? Math.min(BUSY_MS, o.backoff) : Math.min(BACKOFF_MAX_MS, o.backoff * 2 ** Math.max(0, n - 1));
  sSet(K.jobFail, JSON.stringify({ sha: file.sha256, n, until: Date.now() + wait }));
  if (code === "busy") return;
  // a file gone from the release (Kino reports a 404 as `network`) or not the one the index names: the index is owed a read (kept, so a
  // failed index-v2 read cannot send the device back to index.json), and the next step or tick reads it and takes the new file names
  if (code === "bad_hash" || (code === "network" && /HTTP (404|410)/.test(String((e && e.message) || "")))) sSet(K.refreshDue, 1);
  // shortcut: bad_format, too_large, limit, decrypt_failed and invalid_request always fail the same way; they keep the 5-min retry (a new index may fix them), at the cost of downloading the file again
  const err = e instanceof Error ? e : fail(code || "import_failed", String((e && e.message) || code || "import failed"));
  err.native = true; // step's catch: the v1 rule (drop the index on bad_hash) does not apply
  throw err;
}

/** One file through Kino: start it, or poll the job in flight. Returns the summary when the file is applied, else null. */
async function nativeRun(file, o) {
  let job = parse(sGet(K.job), null);
  if (job && job.sha !== file.sha256) { sDel(K.job); job = null; }
  try {
    if (!job) {
      const had = parse(sGet(K.jobFail), null);
      if (had && had.sha === file.sha256 && Date.now() < int(had.until)) { // backing off
        if (o.waitMs) await kino.sleep(Math.max(0, Math.min(o.waitMs, int(had.until) - Date.now(), o.end - Date.now()))); // setup's loop has no timer: do not spin
        return null;
      }
      const r = await kino.catalog.importFile({
        url: file.url, sha256: file.sha256, gzip: true,
        decrypt: { alg: "aes-256-gcm", key: kino.secret("catalogKey"), keyEncoding: "hex", iv: file.iv, ivEncoding: "hex" },
      });
      job = { job: r.job, sha: file.sha256 };
      sSet(K.job, JSON.stringify(job));
    }
    let st = await kino.catalog.importStatus(job.job);
    // setup's loop (waitMs) has no timer behind it: poll here, paced, until the file is in or the step's budget ends
    while (o.waitMs && st.state === "running" && Date.now() + o.waitMs < o.end) { await kino.sleep(o.waitMs); st = await kino.catalog.importStatus(job.job); }
    o.phase = st.phase;
    if (st.state === "failed") throw fail((st.error && st.error.code) || "import_failed", st.error && st.error.message);
    if (st.state !== "done") return null; // running, or a state this plugin does not know: never taken as done
    sDel(K.job);
    sDel(K.jobFail);
    const sm = st.result && st.result.summary;
    return Array.isArray(sm) ? sm : [];
  } catch (e) {
    if (e && e.code === "not_found" && job) { sDel(K.job); return null; } // Kino forgot the job (restart): imports are all-or-nothing, start it again
    importFailed(file, e, o);
    return null;
  }
}

/** The progress of a native step that is waiting on a file: the base part at the cursor (its label follows Kino's phase) or the chunks left. */
function nativeProgress(ix, o) {
  if (sGet(K.importBase) == null) return chunksStatus(ix);
  const parts = ix.base.parts, p = int(sGet(K.importPart)), total = int(sGet(K.importTotal)), done = Math.min(total, titlesIn(parts, p));
  const working = o.phase && o.phase !== "download"; // verify, decrypt, inflate, write: Kino has it
  return { done: false, progress: total ? done / total : 0, label: working
    ? say(`Importando parte ${p + 1} de ${parts.length}`, `Importing part ${p + 1} of ${parts.length}`)
    : say(`Descargando parte ${p + 1} de ${parts.length}`, `Downloading part ${p + 1} of ${parts.length}`) };
}

/**
 * One step with Kino doing the import: the base part or chunk at the cursor, started or polled; a finished one is applied to the
 * lists and the next one is started in the same step while there is time.
 * shortcut: `dropped`/`skipped` are not tallied (Kino's result counts them; only diagnostics), upgrade if the numbers are wanted.
 */
async function nativeStep(ix, o) {
  const parts = ix.base.parts;
  for (;;) {
    const base = sGet(K.importBase) != null;
    const p = int(sGet(K.importPart));
    const file = base ? parts[p] : pending(ix)[0];
    if (!file) { if (base) finishBase(ix); return chunksStatus(ix); }
    o.phase = undefined;
    const summary = await nativeRun(file, o);
    if (summary == null) return nativeProgress(ix, o);
    applySummary(summary, !base);
    if (base) { sSet(K.importPart, p + 1); if (p + 1 >= parts.length) finishBase(ix); }
    else {
      // a title hidden here because every copy failed gets another chance when a chunk touched it (a row longer than [i])
      unhide(summary.filter((t) => Array.isArray(t) && t.length > 1).map((t) => String(t[0])));
      sSet(K.seq, Math.max(int(sGet(K.seq)), int(file.to)));
    }
    if (Date.now() >= o.end) return nativeProgress(ix, o);
  }
}

// ---- the chunks ----

function pending(ix) {
  const seq = int(sGet(K.seq));
  return (Array.isArray(ix.chunks) ? ix.chunks : [])
    .filter((c) => c && int(c.to) > seq)
    .sort((a, b) => int(a.from) - int(b.from) || int(a.to) - int(b.to));
}

function chunksStatus(ix, part = 0) {
  const left = pending(ix).length;
  if (!left) return { done: true, progress: 1, label: say("Catálogo al día", "Catalog up to date") };
  const all = Array.isArray(ix.chunks) && ix.chunks.length >= left ? ix.chunks.length : left;
  return { done: false, progress: Math.min(1, Math.max(0, (all - left + part) / all)), label: say(`Aplicando cambios (faltan ${left})`, `Applying changes (${left} left)`) };
}

function storedKeys(d, id, pages) {
  if (typeof d.e === "string") return d.e ? d.e.split(",") : [];
  const out = [];
  for (let j = 0; j < int(d.n); j++) { const e = pages.get(`t:${id}:k${j}`); if (e) out.push(...String(e).split(",")); }
  return out;
}

const titleOfId = (rid) => rid.split(":")[1]; // t:<i>, t:<i>:k<j>, v:<i>:<n>, e:<i>:<n> -> <i>

/**
 * The new state of some titles of a chunk, from what is stored: [{ id, records, remove, kind, g, skip }]. records: the
 * title's blocks, t: record and key pages (empty when it leaves: kind null); remove: the ids it no longer needs. Reads
 * every stored block of each title first, as applyServers needs them all.
 */
async function buildTitles(slice, metaById, serversOf) {
  const stored = new Map((await getAll(slice.map((i) => "t:" + i))).map((r) => [r.id.slice(2), r.data || {}]));
  const blockIds = [], pageIds = [], kinds = {};
  for (const id of slice) {
    const d = stored.get(id), m = metaById.get(id);
    const k = d ? d.k : m && m.k;
    if (k) kinds[id] = k === "s" ? "s" : "m";
    if (!d) continue;
    const series = d.k === "s";
    for (let n = 0; n < int(series ? d.eb : d.vb); n++) blockIds.push(`${series ? "e" : "v"}:${id}:${n}`);
    for (let j = 0; j < int(d.n); j++) pageIds.push(`t:${id}:k${j}`);
  }
  const blocks = await getAll(blockIds);
  const pages = new Map((await getAll(pageIds)).map((r) => [r.id, r.data && r.data.e]));
  const res = applyServers(blocks, { servers: slice.flatMap((id) => serversOf.get(id) || []) }, kinds);
  const writes = new Map(), removes = new Map();
  for (const r of res.write) { const i = titleOfId(r.id); if (!writes.has(i)) writes.set(i, []); writes.get(i).push(r); }
  for (const rid of res.remove) { const i = titleOfId(rid); if (!removes.has(i)) removes.set(i, []); removes.get(i).push(rid); }
  const out = [];
  for (const id of slice) {
    const od = stored.get(id);
    const meta = metaById.get(id) || (od ? { ...od, i: id } : null);
    if (!meta) { out.push({ id, records: [], remove: [], skip: true }); continue; } // nothing to hang its servers on
    const series = kinds[id] === "s";
    const touched = Object.prototype.hasOwnProperty.call(res.counts, id);
    const count = touched ? res.counts[id] : od ? int(series ? od.eb : od.vb) : 0;
    const pagesBefore = od ? int(od.n) : 0;
    const remove = [...(removes.get(id) || [])];
    if (!count) { // no server left: the title leaves kino.catalog and the lists
      if (od) { remove.push("t:" + id); for (let j = 0; j < pagesBefore; j++) remove.push(`t:${id}:k${j}`); }
      out.push({ id, records: [], remove, kind: null });
      continue;
    }
    const keys = series ? (touched ? res.keys[id] || [] : storedKeys(od, id, pages)) : [];
    const t = titleRecord({ ...meta, i: id, k: series ? "s" : "m" }, series ? { eb: count, keys, pages: pagesBefore } : { vb: count, pages: pagesBefore });
    out.push({ id, records: [...(writes.get(id) || []), ...t.records], remove: [...remove, ...t.remove], kind: series ? "s" : "m", g: meta.g, ok: meta.ok, y: meta.y, l: meta.l });
  }
  return { out, dropped: res.dropped, skipped: res.skipped };
}

/**
 * One bounded step of a chunk: from its cursor, its titles in upsert calls of whole titles, each call's stale ids removed
 * right after; the cursor and the lists saved at the end of the step. Its changes are absolute states, so the titles of
 * a step cut short are simply written again by the next one.
 */
/** The titles hidden here because every copy failed (`noCopy`, written by plugin.js), without [ids]: a new live copy may work. */
function unhide(ids) {
  if (!ids.length) return;
  try {
    const list = parse(sGet("noCopy"), []);
    if (!Array.isArray(list)) return;
    const kept = list.filter((x) => !(Array.isArray(x) && ids.includes(String(x[0]))));
    if (kept.length !== list.length) sSet("noCopy", JSON.stringify(kept));
  } catch { /* no storage: the title just stays hidden for its 7 days */ }
}

async function chunkStep(ix, c, o) {
  if (sGet(K.chunkSha) !== c.sha256) { // another chunk, or the open one grew: from its first title
    // The ids a cut try still owed (chunkRemove) stay owed: the open chunk only grows, so their titles are written again
    // by this one and the ids removed then (never one that write uses again).
    sSet(K.chunkCursor, 0);
    sSet(K.chunkSha, c.sha256);
  }
  const doc = await openKept(c, o);
  if (!doc) return chunksStatus(ix); // downloaded and kept: applied from the next step on
  const ch = chunkChanges(doc);
  const metaById = new Map(ch.titles.map((m) => [m.i, m]));
  const serversOf = new Map();
  for (const s of ch.servers) { if (!serversOf.has(s.titleId)) serversOf.set(s.titleId, []); serversOf.get(s.titleId).push(s); }
  const ids = [...new Set([...metaById.keys(), ...serversOf.keys()])];
  let cursor = Math.min(int(sGet(K.chunkCursor)), ids.length);
  // ids a cut try of these same titles meant to remove: removed once their title is written again
  const pend = new Set(parse(sGet(K.chunkRemove), []));
  const L = loadLists();
  let calls = 0, savedAt = 0, saved = cursor;
  const save = () => { // lists, removals still owed and cursor together: a cut redoes the groups after the last save
    saveLists(L);
    if (pend.size) sSet(K.chunkRemove, JSON.stringify([...pend])); else sDel(K.chunkRemove);
    sSet(K.chunkCursor, cursor);
    saved = cursor;
    savedAt = Date.now();
  };
  const more = () => calls === 0 || (calls < o.batches && Date.now() < o.end);
  while (cursor < ids.length && more()) {
    const built = await buildTitles(ids.slice(cursor, cursor + SLICE), metaById, serversOf);
    tally(built.dropped, built.skipped);
    let j = 0;
    while (j < built.out.length && more()) {
      const group = [];
      let n = 0;
      while (j < built.out.length && (!group.length || n + built.out[j].records.length <= o.batch)) { n += built.out[j].records.length; group.push(built.out[j++]); }
      for (const t of group) for (const rid of t.remove) pend.add(rid);
      sSet(K.chunkRemove, JSON.stringify([...pend])); // before the write: a cut after it still removes them
      const records = group.flatMap((t) => t.records);
      // one call: whole titles (only a title with more than 500 records alone needs more than one)
      for (let a = 0; a < records.length; a += BATCH) await upsert(records.slice(a, a + BATCH));
      calls++;
      const mine = new Set(group.map((t) => t.id));
      for (const r of records) pend.delete(r.id); // owed by an earlier try, but this write uses it again
      const gone = [...pend].filter((rid) => mine.has(titleOfId(rid)));
      await removeAll(gone);
      for (const rid of gone) pend.delete(rid);
      for (const t of group) {
        if (t.skip) continue;
        listDrop(L, t.id);
        if (t.kind) listAdd(L, t.id, t.kind, t.g, t.ok, t.y, t.l);
      }
      // a live copy that arrives for a title hidden on this phone (every copy failed) gives it another chance
      unhide(group.filter((t) => !t.skip && (serversOf.get(t.id) || []).some((x) => x.alive)).map((t) => t.id));
      cursor += group.length;
      if (!savedAt || Date.now() - savedAt >= SAVE_MS) save();
    }
  }
  if (cursor !== saved) save();
  if (cursor < ids.length) {
    return chunksStatus(ix, ids.length ? cursor / ids.length : 0);
  }
  tally(0, ch.skipped);
  sSet(K.seq, Math.max(int(sGet(K.seq)), int(c.to)));
  for (const k of [K.chunkSha, K.chunkCursor, K.chunkRemove]) sDel(k);
  dropStash();
  return chunksStatus(ix);
}

// ---- the step ----

/**
 * ONE bounded step towards an up-to-date catalog (setupRun and the screen call it until `done`). No catalog, another
 * schema or too far behind: the current base, part by part (resumable from kino.storage); then the chunks with
 * `to` > seq, in order, each over as many steps as it needs. A file that fails throws and is not applied; a file that is
 * not the one named (bad_hash) or is gone (404) drops the index, so the next step reads it again. A download that only
 * failed (offline, timeout, a server error) keeps the index: what is already kept is still applied offline.
 * A step refused for low free space throws `no_space` (status().noSpace until a step works again).
 * @param {{key?:string, batch?:number, batches?:number, budgetMs?:number, indexTried?:boolean, deadline?:number, waitMs?:number, backoffMs?:number}} [opts] waitMs: native path only, setup's loop (no timer behind it) polls Kino's import every waitMs inside the step; backoffMs: first retry wait of a failed import (5 s). key: hex AES key
 *   (tests); batch (≤ 500 records per upsert call) and batches (calls per step) bound the step, besides its time budget;
 *   budgetMs: a shorter budget than the usual 10 s (the screen's catch-up asks 3 s, so the person's taps never wait long);
 *   indexTried: the caller has just tried the index (ensureFresh), so this step never reads it again (one read per tick).
 * @returns {Promise<{done:boolean, progress:number, label:string}>}
 */
export async function step(opts = {}) {
  const o = {
    t0: Date.now(), // the step's budget counts from here: the index, the download and the opening of the file included
    key: opts.key,
    batch: Math.max(1, Math.min(BATCH, int(opts.batch) || BATCH)),
    batches: Math.max(1, int(opts.batches) || BATCHES),
    budget: Math.max(1, Math.min(BUDGET_MS, int(opts.budgetMs) || BUDGET_MS)),
    deadline: 0, end: 0,
    m: { download: 0, open: 0, build: 0, upsert: 0, save: 0, calls: 0, records: 0 }, // where the step's time went (logged)
  };
  // deadline: when the event this step runs in must be over (the caller's clock, so a chained step or a read of the index
  // before it count): downloads and work end by it
  o.deadline = int(opts.deadline) || o.t0 + STEP_LIMIT_MS;
  o.end = Math.min(o.t0 + o.budget, o.deadline - SAFETY_MS);
  try {
    // a reinstall (stale lists) reads the live index first: the stored one may name a base that is gone (it would install twice)
    if (!opts.indexTried && (sGet(K.refreshDue) != null || reinstallDue())) await readIndex(0, o.key); // owed by resolve; offline, the stored index goes on
    const ix = storedIndex() || (opts.indexTried ? null : await readIndex(0, o.key));
    if (!ix) throw fail("unavailable", "catalog index unavailable");
    const importing = sGet(K.importBase);
    const v2 = ix.native === true; // storedIndex gives such an index only when Kino has importFile
    o.backoff = int(opts.backoffMs ?? BACKOFF_MS);
    o.waitMs = int(opts.waitMs);
    let r = null;
    if (importing != null ? importing !== baseKey(ix) : await needsBase(ix)) {
      // A catalog already there (stale lists, a base cut again) is emptied only once the new base's first part is in hand: a step
      // that cannot download (offline) leaves it as it is. A download ends the step, as it always did: the next one imports.
      // Note: while the old catalog is still there, the new part is kept (openKept) beside it, so the stash is fuller during a reinstall
      // than during a first install: a no_space can show up here on a device that had room for the first one.
      let downloaded = false;
      if (!v2 && (sGet(K.seq) != null || int(sGet(K.importPart)) >= 1) && ix.base.parts[0]) downloaded = !(await openKept(ix.base.parts[0], o));
      await startBase(ix);
      if (downloaded) r = importProgress(ix.base.parts);
    }
    if (r) { /* the import's first step was the download */ }
    else if (v2) r = await nativeStep(ix, o);
    else if (sGet(K.importBase) != null) r = await importStep(ix, o);
    else {
      const next = pending(ix)[0];
      r = next ? await chunkStep(ix, next, o) : chunksStatus(ix);
    }
    if (sGet(K.noSpace) != null) sDel(K.noSpace);
    logStep(o);
    return r;
  } catch (e) {
    logStep(o);
    if (e && !e.native && (e.code === "bad_hash" || (e.code === "download_failed" && e.status === 404))) { sDel(K.index); sDel(K.indexAt); }
    if (e && e.code === "no_space") sSet(K.noSpace, 1);
    else if (sGet(K.noSpace) != null) sDel(K.noSpace); // failing for another reason now (offline): no longer "free up space"
    throw e;
  }
}

function logStep(o) {
  const total = Date.now() - o.t0;
  if (total < 300) return;
  const m = o.m;
  try { kino.log(`[mv] step ${total}ms download=${m.download}ms open=${m.open}ms build=${m.build}ms upsert=${m.upsert}ms (${m.calls} calls, ${m.records} records) lists=${m.save}ms`); } catch { /* no log */ }
}

/** Cheap and synchronous: ready = a base finished and no import in flight; cursor/total = titles of the import. */
export function status() {
  const importing = sGet(K.importBase) != null;
  let cursor = 0, total = 0;
  if (importing) {
    total = int(sGet(K.importTotal));
    const ix = storedIndex();
    const parts = ix && baseKey(ix) === sGet(K.importBase) ? ix.base.parts : [];
    cursor = Math.min(total, titlesIn(parts, int(sGet(K.importPart))) + int(sGet(K.importCursor)));
  }
  const ready = sGet(K.seq) != null && !importing;
  // usable: the rows can be drawn (part 1 of the base is in, or the base is whole); the rest imports behind them
  // a catalog whose lists an older plugin made is not usable: the next step installs the base again
  const stale = sGet(K.seq) != null && !importing && sGet(K.listsV) !== String(LISTS_V);
  // an import another plugin version started (0.2.1 kept the base id alone as its key; ours is "<id>:<hashes>") built other lists:
  // its parts are not drawn from, the next step starts the import again
  const ours = /^[^:]+:/.test(String(sGet(K.importBase)));
  return { ready, importing, cursor, total, titles: int(sGet(K.titles)), noSpace: sGet(K.noSpace) != null, usable: !stale && (ready || (importing && ours && int(sGet(K.importPart)) >= 1)) };
}
