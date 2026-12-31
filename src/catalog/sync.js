// Keeping kino.catalog up to date with the catalog release: the same rule for every install (README "How the plugin
// keeps it"). Uses the global `kino` (kino.catalog, kino.storage with storageLarge).
//
// The plugin reads only `index-v3.json` (release.js: raw, then the Release). It names the files of the base (`lists`, then the
// `parts`) and the `chunks` after it. Every file goes through ONE step, `fileStep`, on every Kino: Kino's kino.catalog.importFile
// when it has it (it downloads, checks, decrypts, inflates and writes the file itself), else this plugin does the same (`jsRun`:
// download, check, decrypt, parse, upsert in batches). Both read the same files: { v: 1, upsert, remove, summary }. A file has no
// url: the host is HOSTS[n] + name (router, raw, Release), alternating by how many times the file failed. Only `t:` and `t:k` records are
// stored here; a title's links come from its own file when the title is opened (titlefile.js).
//
// State in kino.storage (keys K below):
//   schema, baseId, seq       the base the catalog came from and the last change applied (seq set = a base finished)
//   index, nextRead           the last index read, and when the next read is due (local ms): the wait comes from the index's
//                             `nextAt` and the server's clock, 1 to 24 h (12 h without a clock) plus up to 30 min at random
//   refreshDue                a read of the index owed (resolve had no time for it, or a file is gone): the next ensureFresh or step reads it
//   noSpace                   the last step was refused for low free space (catalogLarge needs 500 MiB free)
//   home                      the curated Home rows (index.home, a small sealed file with its own url): { sha, at, rows: [{ r, ids }] }, <= 50 KB;
//                             read with the index, the last one stays when the file is missing or fails
//   listsV                    the lists' format the catalog was made with (LISTS_V)
//   importBase, importPart,   the base import in flight: its id and its files' hashes, how many of its files are in (the `lists`
//   importTotal               first, then each part), and how many titles the whole base has (for the progress)
//   importEarly               how many parts Kino brought in before the lists (earlyParts), until the import ends
//   importCursor              the record of the file being applied (by the JS path) that the next step goes on from: "<sha>:<n>"
//   importJob, importFail     the Kino import job in flight {job, sha}; the last failure {sha, n, until} (retry backoff, and the host to try next)
//   wipe                      "Recargar todo" was asked: the next base starts from an empty catalog (cleared once its first file is in hand)
//   migrated                  the leftovers of the older plugins' import paths were dropped (dropOld), once
//   stash, stash.<j>          the file being applied as downloaded (sealed, base64) in pieces of 1.5 MB (a part of <= 1.2 MB
//                             sealed is <= 1.6 MB of base64: 2 values). A step that downloads only checks and keeps it; the next
//                             steps open it (sha256, decrypt, gunzip, parse) from storage. Never the decrypted text. If even the
//                             sealed body does not fit, it is opened right away and downloaded again by the next step.
//   recentM, recentS          title ids, newest (highest id) first; genres: { code: [ids, newest first] } (each cut to
//                             GENRE_CAP: 2 MB is the most one value holds); titles: count
//   buckets, cats             what the tabs and rows are drawn from (lists.js): { key: [okIds, restIds] }, each part newest
//                             first and cut to CAP; cats: { m, s: how many movies and series, Anime: n, ... } so the tabs
//                             that have titles are known without reading the lists
//   facets, gnames            the Explorar screen's lists (lists.js): { key: [okIds, restIds] } by kind, year and language,
//                             each part cut to CAP_F; gnames: the 40 most populated genres (not categories)
//
// The lists come ready-made in the `lists` file (written as they are, first of a new install). After that only a chunk touches
// them: its `summary` has [i, k, g, ok, y, l] per title (or [i]: the title left the catalog), which applyRows applies. A part
// has no summary.
//
// A step is bounded: either one download (kept, not opened), or one open and then up to `batches` upsert calls of `batch` (500)
// records within BUDGET_MS. A cut in the middle of a file goes on from importCursor: upserts are absolute, so a repeat is harmless.
// A file gone from every host or with a wrong hash marks the index owed (refreshDue).
//
// A catalog that is already there (an older plugin's, another schema, too far behind, stale lists) is imported OVER, in place:
// kino.catalog is not cleared, `seq` and `schema` stay the old ones until the import ends (a cut finds its way back to the same
// import), and status() stays ready and usable (search and the rows go on). Only a first install, an install of an older plugin that
// was cut in the middle of its own import (it has no complete catalog), "Recargar todo" (`wipe`) and a catalog Kino emptied start from
// an empty catalog. Before the new lists are written, the titles the old lists name and the new ones do not lose their `t:` and key
// pages (dropGone); their v:/e: blocks stay (nothing reads them without a `t:`).
//
// Who runs the steps: Kino's setup (setupRun) and the screen (the welcome's timer, the gate's ticks, then the catch-up timer behind the
// rows); before the person opens the plugin, importAhead behind one of Kino's own calls.
// This plugin declares no job (kino.catalog is writable from a job since Kino 0.9.95, but it has none): besides the screen and setup, Kino's Home call
// (home(), homeStep in plugin.js) applies a short step at most once a minute; a chunk published while all of them are idle is applied the next time
// the screen is open (its catch-up) or setup runs; resolve only marks the index read as due.

import { HOSTS, fetchIndexV3, fetchFile, checkFile, openFile, FILE_TIMEOUT_MS } from "./release.js";
import { cleanHome, cleanLogos, applyRows } from "./lists.js";

export const K = {
  schema: "schema", baseId: "baseId", seq: "seq", index: "index", nextRead: "nextRead",
  importBase: "importBase", importPart: "importPart", importCursor: "importCursor", importTotal: "importTotal", early: "importEarly",
  stash: "stash", recentM: "recentM", recentS: "recentS", genres: "genres", titles: "titles",
  refreshDue: "refreshDue", noSpace: "noSpace", buckets: "buckets", cats: "cats", facets: "facets", gnames: "gnames", listsV: "listsV", home: "home", homeTry: "homeTry",
  job: "importJob", jobFail: "importFail", wipe: "wipe", migrated: "migrated",
};

const BATCH = 500; // kino.catalog's most per upsert / get / remove
const BATCHES = 40; // upsert calls per step (the time budget usually ends it first)
const BUDGET_MS = 10000; // the whole step, from its very start, opening the stored file included (Kino gives a setup step 20 s)
// The lists' format: a catalog whose lists were made by an older plugin (no marker, or another number) is installed again.
export const LISTS_V = 3;
const SAFETY_MS = 2000; // a step's work ends this long before its deadline
const STEP_LIMIT_MS = 17000; // a download ends (or fails) by this long after the step's start: inside Kino's 20 s
const OPEN_ROOM_MS = 5000; // opening a kept part (read, decrypt, unzip, parse) is not started with less of the event than this left
const HOME_LOGOS_RETRY_MS = 10 * 60 * 1000;
const MIN_FILE_MS = 3000; // the least time a download is given
const SAVE_MS = 2000; // the cursor is written after the first batch, then at most this often (and at the step's end)
const HOUR_MS = 3600 * 1000;
const READ_JITTER_MS = 30 * 60 * 1000;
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

/** Kino offers kino.catalog.importFile (0.9.97+): it imports the files itself; without it the plugin does (jsRun). */
const nativeOn = () => !!kino.catalog && typeof kino.catalog.importFile === "function";

function storedIndex() {
  const ix = parse(sGet(K.index), null);
  return ix && ix.schema === 3 && ix.base && Array.isArray(ix.base.parts) && ix.lists ? ix : null; // an older plugin's index is read again
}

/** famili's share of plays that worked per host in the last 14 days, `{ host: 0..1 }`; {} until an index names them. */
export function hostScores() {
  const h = storedIndex() && storedIndex().hosts;
  return h && typeof h === "object" && !Array.isArray(h) ? h : {};
}

/** When the next read of the index is due (local ms): the index's `nextAt` by the server's clock, 1 to 24 h; 12 h without a clock. */
function nextReadAt(ix, serverNow) {
  const at = Date.parse(ix.nextAt);
  const wait = serverNow !== null && Number.isFinite(at) ? Math.min(24 * HOUR_MS, Math.max(HOUR_MS, at - serverNow)) : 12 * HOUR_MS;
  return Date.now() + wait + Math.floor(Math.random() * READ_JITTER_MS);
}

/** A read is due when none was planned, its time came, or it lies more than a day ahead (the clock moved back). */
function readDue() {
  const at = int(sGet(K.nextRead)), now = Date.now();
  return !at || now >= at || at - now > 25 * HOUR_MS;
}

async function readIndex(timeoutMs, key, { home = true, deadline = 0 } = {}) {
  const got = await fetchIndexV3(timeoutMs ? { timeoutMs } : undefined);
  if (!got) return null;
  const ix = got.index;
  sSet(K.index, JSON.stringify(ix));
  sSet(K.nextRead, nextReadAt(ix, got.serverNow));
  if (sGet(K.refreshDue) != null) sDel(K.refreshDue);
  if (home && status().usable) await readHome(ix, key, deadline); // a first install reads it once part 1 is in (step)
  return ix;
}

/** The curated Home rows named by the index (`home`): downloaded when they changed; an index without them, a failed download
 *  or a file that is not what it says leaves the last ones. Never throws. */
let homeKept = { storage: /** @type {any} */ (null), sha: "" }; // the curated file known to be kept: its ~280 KB are not read and parsed on every tick
const homeIs = (sha) => homeKept.storage === kino.storage && homeKept.sha === sha;

async function readHome(ix, key, deadline = 0) {
  const h = ix.home;
  if (!h || typeof h !== "object" || typeof h.url !== "string" || typeof h.sha256 !== "string" || homeIs(h.sha256)) return;
  try {
    const have = parse(sGet(K.home), null);
    // (a copy kept by a plugin that did not keep the logos has the sha but no `logos`: read once more)
    if (have && have.sha === h.sha256 && have.logos && typeof have.logos === "object") { homeKept = { storage: kino.storage, sha: h.sha256 }; return; }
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
 * Reads the index when its time came (now if `force`, or when a read is due) and keeps it: `step` applies what it says
 * is missing. Never throws for the network: false when the read failed (the stored index stays, and the next call tries again).
 * @param {{force?:boolean, timeoutMs?:number, key?:string, home?:boolean, deadline?:number}} [opts] home: false skips the curated rows' download (resolve); deadline: the event's end. key: hex AES key (tests). timeoutMs: the index read's own limit (at most 8 s).
 * @returns {Promise<boolean>}
 */
export async function ensureFresh({ force = false, timeoutMs = 0, key, home = true, deadline = 0 } = {}) {
  // while the stored curated rows lack `logos` (a copy kept by an older plugin) the index is read at once, tried at most every 10 minutes
  const named = home ? storedIndex()?.home : null;
  const kept = home && !(named && homeIs(named.sha256)) ? parse(sGet(K.home), null) : null;
  const logosOwed = !!kept && !kept.logos && Date.now() - int(sGet("homeLogosTry")) > HOME_LOGOS_RETRY_MS;
  if (logosOwed) sSet("homeLogosTry", Date.now());
  if (!force && sGet(K.refreshDue) == null && !reinstallDue() && !logosOwed && !readDue()) {
    // the index is not due, but the curated rows it names may still be owed (a failed download, or resolve skipped it)
    if (home && status().usable) { const ix = storedIndex(); if (ix) await readHome(ix, key, deadline); }
    return true;
  }
  return (await readIndex(timeoutMs, key, { home, deadline })) != null;
}

/** The index is owed a read (resolve had no time left for it): the next ensureFresh or step reads it. */
export function markRefreshDue() {
  sSet(K.refreshDue, 1);
}

/**
 * "Recargar todo": the catalog is cleared and installed again from the current base (the live index is read first, and the
 * catalog on hand stays until the new base's first file is downloaded: offline nothing is lost).
 */
export function requestReinstall() {
  sSet(K.wipe, 1);
  sSet(K.refreshDue, 1);
}

// ---- lists ----

/** Stores the plain values of the lists (`listValues`' shape). */
function writeLists(v) {
  sSet(K.recentM, JSON.stringify(v.recentM));
  sSet(K.recentS, JSON.stringify(v.recentS));
  sSet(K.genres, JSON.stringify(v.genres));
  sSet(K.buckets, JSON.stringify(v.buckets));
  sSet(K.facets, JSON.stringify(v.facets));
  sSet(K.gnames, JSON.stringify(v.gnames));
  sSet(K.cats, JSON.stringify(v.cats));
  sSet(K.titles, v.titles);
}

/** Applies a chunk's summary to the stored lists (applyRows). */
function applySummary(summary) {
  const v = {};
  for (const k of ["recentM", "recentS", "genres", "buckets", "facets"]) v[k] = parse(sGet(K[k]), null);
  writeLists(applyRows(v, Array.isArray(summary) ? summary : []));
}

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

// ---- kino.catalog in batches ----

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

/** The last failure of this file ({ sha, n, until }), or null. */
function failure(file) {
  const had = parse(sGet(K.jobFail), null);
  return had && had.sha === file.sha256 ? had : null;
}

/**
 * The checked body of a file from the first host whose copy is good: the next host after each failure (the first one is
 * chosen by how many times the file failed), each with its share of the time left. A throw carries `tried`, the hosts it asked.
 */
async function download(file, o) {
  const first = int(failure(file) && failure(file).n);
  let err = null;
  for (let h = 0; h < HOSTS.length; h++) {
    const left = o.deadline - Date.now();
    if (h && left < MIN_FILE_MS) break;
    const d0 = Date.now();
    try {
      const body = await fetchFile(file, { host: (first + h) % HOSTS.length, timeoutMs: Math.max(MIN_FILE_MS, Math.min(FILE_TIMEOUT_MS, Math.floor(left / (HOSTS.length - h)))) });
      checkFile(file, body);
      return body;
    } catch (e) { err = Object.assign(e instanceof Error ? e : fail("download_failed"), { tried: h + 1 }); } finally { o.m.download += Date.now() - d0; }
  }
  throw err;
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
  const got = { body: await download(file, o) };
  if (stashBody(file.sha256, /** @type {string} */ (got.body))) return null;
  return keep(openFile(file, got, { key: o.key }), false);
}

// ---- the base ----

/** What names the import in flight: the base's id and its files' hashes (a base cut again under the same id is another import). The
 *  "3/" tells it from the key an older plugin left, whose half catalog is no usable one. */
const baseKey = (ix) => `3/${ix.base.id}:${[ix.lists, ...ix.base.parts].map((p) => String((p && p.sha256) || "").slice(0, 8)).join(".")}`;
const ownKey = (k) => typeof k === "string" && k.startsWith("3/");

/** How many parts of the base are in: some may be before the lists. */
const partsIn = () => Math.max(early(), int(sGet(K.importPart)) - 1);
const early = () => int(sGet(K.early));
const titlesIn = (parts, upto) => parts.slice(0, upto).reduce((n, p) => n + int(p && p.titles), 0);

async function needsBase(ix) {
  const seq = sGet(K.seq);
  if (seq == null) return true; // no catalog yet
  if (sGet(K.wipe) != null) return true; // "Recargar todo"
  if (sGet(K.listsV) !== String(LISTS_V)) return true; // its lists were made by an older plugin (0.2.x): the rows need them whole
  if (sGet(K.schema) !== String(ix.schema)) return true;
  // Too far behind, only when the current base is ahead of us: a release whose oldest change is past its own base
  // (oldest > base.seq + 1) cannot be caught up by installing that base again (it would reinstall forever), so the
  // install keeps its catalog and applies the chunks there are.
  if (int(seq) + 1 < int(ix.oldest) && int(seq) < int(ix.base.seq)) return true;
  return (await kino.catalog.count()) === 0; // emptied (reset, or a damaged file Kino replaced)
}

/** The base starts from an empty catalog: no catalog yet (a first install, or an older plugin's cut import), "Recargar todo", or Kino emptied it. */
async function startsEmpty() {
  return sGet(K.seq) == null || sGet(K.wipe) != null || (await kino.catalog.count()) === 0;
}

/**
 * A (re)install from the current base. `empty`: kino.catalog and the lists are cleared first (the first file, if in hand, is kept);
 * else the catalog, its lists and its place (`seq`, `schema`) stay as they are and the base is imported over them.
 */
async function startBase(ix, empty) {
  if (empty) {
    await kino.catalog.clear();
    for (const k of [K.seq, K.baseId, K.schema, K.recentM, K.recentS, K.genres, K.buckets, K.cats, K.facets, K.gnames, K.titles, K.wipe]) sDel(k);
  }
  const st = parse(sGet(K.stash), null);
  if (!((held && held.sha === ix.lists.sha256) || (st && st.sha === ix.lists.sha256))) dropStash();
  sDel(K.importCursor);
  sDel(K.job);
  sDel(K.early);
  sSet(K.importPart, 0);
  sSet(K.importTotal, titlesIn(ix.base.parts, ix.base.parts.length));
  sSet(K.importBase, baseKey(ix));
}

function finishBase(ix) {
  sSet(K.seq, ix.base.seq);
  sSet(K.baseId, ix.base.id);
  sSet(K.listsV, LISTS_V);
  sSet(K.schema, ix.schema);
  for (const k of [K.importBase, K.importPart, K.importCursor, K.importTotal, K.early, K.wipe]) sDel(k);
  dropStash();
}

/** What the import paths of the older plugins left in storage, dropped once (stash pieces are megabytes). */
function dropOld() {
  if (sGet(K.migrated) != null) return;
  const st = parse(sGet(K.stash), null);
  for (let j = 0; j < int(st && st.n); j++) sDel(`${K.stash}.${j}`);
  for (const k of [K.stash, "chunkSha", "chunkCursor", "chunkRemove", "dropped", "skipped", "indexAt", K.job, K.jobFail]) sDel(k);
  sSet(K.migrated, 1);
}

// ---- one file, through Kino or through this plugin ----

const BACKOFF_MS = 5000; // a failed import waits this, doubling per failure up to BACKOFF_MAX_MS
const BACKOFF_MAX_MS = 300000;
const BUSY_MS = 3000;
const POLL_HOLD_MS = 1500; // a screen step waits this long at most for Kino's import: the person's taps wait behind it

/** True while this file's last failure still makes it wait (setup's loop has no timer: it sleeps here instead of spinning). */
async function backingOff(file, o) {
  const had = failure(file);
  if (!had || Date.now() >= int(had.until)) return false;
  if (o.waitMs) await kino.sleep(Math.max(0, Math.min(o.waitMs, int(had.until) - Date.now(), o.end - Date.now())));
  return true;
}

/**
 * A failed (or refused) import: its job is forgotten and the next try takes the next host at once, and waits only once every host
 * has failed (cancelled: none; busy: a little). Throws real failures. `both`: every host was asked in this very try.
 */
function importFailed(file, e, o, both = false) {
  sDel(K.job);
  const code = e && e.code;
  if (code === "cancelled") return; // clear/update cancelled it: the next step starts it again
  if (code === "no_space") throw e; // not the file's fault: no wait, the step says so
  const had = failure(file);
  const n = code === "busy" ? (had ? int(had.n) : 0) : (had ? int(had.n) : 0) + 1;
  // Another host has not failed yet: try it at once (with the first one down, a wait per file would cost 5 s on every part). The backoff
  // starts when every host has failed (a JS try asks them all, so `both` is that already) and doubles from there. Each failure still
  // ends the step, so setup's loop and the screen's ticks run at most HOSTS.length quick tries before the first wait.
  const wait = code === "busy" ? Math.min(BUSY_MS, o.backoff)
    : !both && n < HOSTS.length ? 0 : Math.min(BACKOFF_MAX_MS, o.backoff * 2 ** Math.max(0, both ? n - 1 : n - HOSTS.length));
  sSet(K.jobFail, JSON.stringify({ sha: file.sha256, n, until: Date.now() + wait }));
  if (code === "busy") return;
  // a file gone from the host (Kino reports a 404 as `network`) or not the one the index names, on every host: the index is owed a
  // read, and the next step or tick reads it and takes the new file names
  const gone = code === "bad_hash" || (code === "download_failed" && (e.status === 404 || e.status === 410)) || (code === "network" && /HTTP (404|410)/.test(String((e && e.message) || "")));
  if (gone && (both || n >= HOSTS.length)) sSet(K.refreshDue, 1);
  // shortcut: bad_format, too_large, limit, decrypt_failed and invalid_request always fail the same way; they keep the 5-min retry (a new index may fix them), at the cost of downloading the file again
  throw e instanceof Error ? e : fail(code || "import_failed", String((e && e.message) || code || "import failed"));
}

/** Asks Kino to import a file, from the host its failures point at, and keeps the job. */
async function startImport(file) {
  const had = failure(file);
  const r = await kino.catalog.importFile({
    url: HOSTS[int(had && had.n) % HOSTS.length] + file.name, sha256: file.sha256, gzip: true,
    decrypt: { alg: "aes-256-gcm", key: kino.secret("catalogKey"), keyEncoding: "hex", iv: file.iv, ivEncoding: "hex" },
  });
  const job = { job: r.job, sha: file.sha256 };
  sSet(K.job, JSON.stringify(job));
  return job;
}

/** One file through Kino: start it, or poll the job in flight. Returns the summary when the file is applied, else null. */
async function nativeRun(file, o) {
  let job = parse(sGet(K.job), null);
  if (job && job.sha !== file.sha256) { sDel(K.job); job = null; }
  try {
    if (!job) {
      if (await backingOff(file, o)) return null;
      job = await startImport(file);
    }
    let st = await kino.catalog.importStatus(job.job);
    // setup's loop (waitMs) has no timer behind it: poll here, paced, until the file is in or the step's budget ends
    while (o.waitMs && st.state === "running" && Date.now() + o.waitMs < o.end) { await kino.sleep(o.waitMs); st = await kino.catalog.importStatus(job.job); }
    // the screen's tick (pollMs) waits a little too: an import takes less than the 1-2 s between ticks, and each file would cost two
    while (o.pollMs && st.state === "running" && Date.now() + o.pollMs < Math.min(o.end, o.t0 + POLL_HOLD_MS)) { await kino.sleep(o.pollMs); st = await kino.catalog.importStatus(job.job); }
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

/** The same through this plugin (a Kino without importFile): the answer is nativeRun's, the summary once the file is applied, else null. */
async function jsRun(file, o) {
  if (await backingOff(file, o)) return null;
  let doc;
  try {
    const w0 = Date.now();
    doc = await openKept(file, o);
    o.m.open += Date.now() - w0;
  } catch (e) { importFailed(file, e, o, (e && e.tried) >= HOSTS.length); return null; }
  o.phase = "write"; // downloaded and kept: it is imported from the next step on
  if (!doc) return null;
  const upserts = Array.isArray(doc.upsert) ? doc.upsert : [];
  const mark = `${file.sha256}:`;
  const at = String(sGet(K.importCursor) || "");
  let cursor = at.startsWith(mark) ? Math.min(int(at.slice(mark.length)), upserts.length) : 0; // another file's cursor is not this one's
  // Removing first, as the app's own import does: an id in both lists ends stored. A cut before the first cursor save repeats it, which is harmless.
  if (cursor === 0) await removeAll(Array.isArray(doc.remove) ? doc.remove : []);
  let savedAt = 0, saved = cursor;
  const save = () => { sSet(K.importCursor, mark + cursor); saved = cursor; savedAt = Date.now(); };
  for (let n = 0; cursor < upserts.length && (n === 0 || (n < o.batches && Date.now() < o.end)); n++) {
    const u0 = Date.now();
    const batch = upserts.slice(cursor, cursor + o.batch);
    await upsert(batch);
    o.m.upsert += Date.now() - u0;
    o.m.calls++; o.m.records += batch.length;
    cursor += batch.length;
    if (!savedAt || Date.now() - savedAt >= SAVE_MS) save();
  }
  if (cursor !== saved) save();
  if (cursor < upserts.length) { o.frac = cursor / upserts.length; return null; }
  sDel(K.importCursor);
  sDel(K.jobFail);
  dropStash();
  return Array.isArray(doc.summary) ? doc.summary : [];
}

/**
 * Over a catalog: the ids the stored lists name and the new lists `v` do not lose their `t:` record and key pages, before `v` is
 * written (the stored lists are the list of what is owed, so a cut repeats it). Done in slices of 500 titles with the count kept in
 * importCursor ("<sha of the lists file>:<done>", in the order of the stored lists), at least one slice per step and no new one after
 * the step's end. Their key pages go first and the `t:` last, so a cut never loses the count of pages left. True when all are gone.
 */
async function dropGone(file, v, o) {
  const keep = new Set([...v.recentM, ...v.recentS].map(String));
  const gone = [...parse(sGet(K.recentM), []), ...parse(sGet(K.recentS), [])].map(String).filter((id) => /^\d{1,15}$/.test(id) && !keep.has(id));
  const mark = `${file.sha256}:`, at = String(sGet(K.importCursor) || "");
  let done = at.startsWith(mark) ? Math.min(int(at.slice(mark.length)), gone.length) : 0;
  while (done < gone.length) {
    if (done && Date.now() >= o.end) return false;
    const slice = gone.slice(done, done + BATCH);
    const ids = [];
    for (const r of await kino.catalog.get(slice.map((i) => `t:${i}`))) {
      for (let j = 0; j < Math.min(int(r.data && r.data.n), 2000); j++) ids.push(`${r.id}:k${j}`);
      ids.push(r.id);
    }
    await removeAll(ids);
    done += slice.length;
    sSet(K.importCursor, mark + done);
  }
  sDel(K.importCursor);
  return true;
}

/** The `lists` file: opened here on every Kino, its values stored as they are (not a kino.catalog import). Answers like a run: [] once applied, else null. */
async function listsRun(file, o) {
  if (await backingOff(file, o)) return null;
  try {
    const w0 = Date.now();
    let doc = await openKept(file, o);
    // a small file: opened in the step that downloaded it while the event has the room for it
    if (!doc && o.deadline - Date.now() >= OPEN_ROOM_MS) doc = await openKept(file, o);
    o.m.open += Date.now() - w0;
    o.phase = "write";
    if (!doc) return null;
    const v = doc.values;
    if (!v || !Array.isArray(v.recentM) || !Array.isArray(v.recentS) || !v.buckets || !v.facets || !v.genres || !v.cats || !Array.isArray(v.gnames)) throw fail("bad_format", "lists file");
    if (!(await dropGone(file, v, o))) return null; // out of time: the next step goes on
    writeLists(v);
    sDel(K.jobFail);
    dropStash();
    return [];
  } catch (e) { importFailed(file, e, o, (e && e.tried) >= HOSTS.length); return null; }
}

/** The progress of a step that is waiting on a file: the base file at the cursor (its label follows the phase) or the chunks left. */
function progress(ix, o) {
  if (sGet(K.importBase) == null) return chunksStatus(ix);
  const parts = ix.base.parts, n = int(sGet(K.importPart)), total = int(sGet(K.importTotal));
  const p = Math.min(Math.max(1, n, early() + 1), parts.length);
  // the part at the cursor counts by how much of it this plugin has written (Kino's own import tells no more than its phase)
  const done = Math.min(total, titlesIn(parts, partsIn()) + Math.floor((o.frac || 0) * int(parts[p - 1] && parts[p - 1].titles)));
  const working = o.phase && o.phase !== "download"; // verify, decrypt, inflate, write: the file is in hand
  const label = n === 0 && (!nativeOn() || (early() && !o.partsOnly)) ? say("Preparando el catálogo", "Preparing the catalog")
    : working && nativeOn() ? say(`Importando parte ${p} de ${parts.length}`, `Importing part ${p} of ${parts.length}`)
      : working ? say(`Importando el catálogo: ${done} de ${total} títulos`, `Importing the catalog: ${done} of ${total} titles`)
        : say(`Descargando parte ${p} de ${parts.length}`, `Downloading part ${p} of ${parts.length}`);
  return { done: false, progress: total ? done / total : 0, label };
}

/**
 * With Kino's import, part 1 goes before the lists: the percentage moves about a second after the opening, and Kino brings part 2 in while
 * this plugin opens the lists (its own work: seconds on a slow TV, with the bar at 0 % all along). True when the lists' turn has come.
 * `o.partsOnly`: nobody waits for the rows yet, so every part goes in and the lists are left for later.
 */
async function earlyParts(parts, o) {
  if (!nativeOn()) return true;
  const n = early();
  if (n >= (o.partsOnly ? parts.length : 1)) return !o.partsOnly;
  if ((await nativeRun(parts[n], o)) == null) return false;
  sSet(K.early, n + 1);
  if (parts[n + 1]) try { await startImport(parts[n + 1]); } catch { /* asked again in its turn, with the retries */ }
  return false; // the step ends here, so the screen says so
}

/**
 * One step: the base file or chunk at the cursor, started or polled; a finished one is applied (a chunk's summary to the lists)
 * and the next one is started in the same step while there is time. A new install goes `lists`, then the parts, then the chunks
 * (with Kino's import, part 1 before the lists: earlyParts).
 */
async function fileStep(ix, o) {
  const parts = ix.base.parts;
  const run = nativeOn() ? nativeRun : jsRun;
  for (;;) {
    const base = sGet(K.importBase) != null;
    const n = int(sGet(K.importPart)); // base files in: the lists, then each part
    const file = base ? (n === 0 ? ix.lists : parts[n - 1]) : pending(ix)[0];
    if (!file) { if (base) finishBase(ix); return chunksStatus(ix); }
    o.phase = undefined;
    if (base && n === 0 && !(await earlyParts(parts, o))) return progress(ix, o);
    const summary = await (base && n === 0 ? listsRun : run)(file, o);
    if (summary == null) return progress(ix, o);
    o.phase = undefined; // the next file starts from its download
    if (base) {
      const at = n === 0 ? early() : n; // the last file in, counting the parts that came before the lists
      sSet(K.importPart, at + 1);
      if (at >= parts.length) finishBase(ix);
    }
    else {
      applySummary(summary);
      // a title hidden here because every copy failed gets another chance when a chunk touched it (a row longer than [i])
      unhide(summary.filter((t) => Array.isArray(t) && t.length > 1).map((t) => String(t[0])));
      sSet(K.seq, Math.max(int(sGet(K.seq)), int(file.to)));
    }
    // Kino does the work of a file in its own time, so the next one starts at once; this plugin's own work ends the step (a download
    // never shares a step with it), except after the small lists file, which leaves the first part's download to this step
    if (Date.now() >= o.end || !(nativeOn() || (base && n === 0))) return progress(ix, o);
  }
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
  const all = Array.isArray(ix.chunks) && ix.chunks.length >= left ? ix.chunks.length : left;
  return { done: false, progress: Math.min(1, Math.max(0, (all - left) / all)), label: say(`Aplicando cambios (faltan ${left})`, `Applying changes (${left} left)`) };
}

// ---- the step ----

/**
 * ONE bounded step towards an up-to-date catalog (setupRun and the screen call it until `done`). No catalog, another
 * schema or too far behind: the current base, file by file (resumable from kino.storage); then the chunks with
 * `to` > seq, in order, each over as many steps as it needs. A file that fails throws and is not applied; one that is gone
 * (404) or is not the one named (bad_hash) on every host also marks the index owed (refreshDue). A download that only
 * failed (offline, timeout, a server error) keeps the index: what is already kept is still applied offline.
 * A step refused for low free space throws `no_space` (status().noSpace until a step works again).
 * @param {{key?:string, batch?:number, batches?:number, budgetMs?:number, indexTried?:boolean, deadline?:number, waitMs?:number, pollMs?:number, backoffMs?:number, partsOnly?:boolean}} [opts] partsOnly: before the person asks for the rows (importAhead): Kino's parts and never the lists; pollMs: the screen's tick: waits up to POLL_HOLD_MS for Kino's import, looking every pollMs; waitMs: setup's loop (no timer behind it) polls Kino's import every waitMs inside the step; backoffMs: first retry wait of a failed import (5 s). key: hex AES key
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
    m: { download: 0, open: 0, upsert: 0, calls: 0, records: 0 }, // where the step's time went (logged)
  };
  // deadline: when the event this step runs in must be over (the caller's clock, so a chained step or a read of the index
  // before it count): downloads and work end by it
  o.deadline = int(opts.deadline) || o.t0 + STEP_LIMIT_MS;
  o.end = Math.min(o.t0 + o.budget, o.deadline - SAFETY_MS);
  try {
    dropOld();
    // a reinstall (stale lists) reads the live index first: the stored one may name a base that is gone (it would install twice)
    if (!opts.indexTried && (sGet(K.refreshDue) != null || reinstallDue())) await readIndex(0, o.key); // owed by resolve; offline, the stored index goes on
    const ix = storedIndex() || (opts.indexTried ? null : await readIndex(0, o.key));
    if (!ix) throw fail("unavailable", "catalog index unavailable");
    const importing = sGet(K.importBase);
    o.backoff = int(opts.backoffMs ?? BACKOFF_MS);
    o.waitMs = int(opts.waitMs);
    o.pollMs = int(opts.pollMs);
    o.partsOnly = !!opts.partsOnly;
    let r = null;
    // a "Recargar todo" asked in the middle of an import over a catalog starts it again, now empty
    if (importing != null ? importing !== baseKey(ix) || (sGet(K.wipe) != null && sGet(K.seq) != null) : await needsBase(ix)) {
      // A catalog already there (stale lists, a base cut again) is touched only once the new base's first file is in hand: a step
      // that cannot download (offline) leaves it as it is. A download ends the step, as it always did: the next one imports.
      // Note: while the old catalog is still there, the new file is kept (openKept) beside it, so the stash is fuller during a reinstall
      // than during a first install: a no_space can show up here on a device that had room for the first one.
      let downloaded = false;
      if (sGet(K.seq) != null || int(sGet(K.importPart)) >= 1) downloaded = !(await openKept(ix.lists, o));
      await startBase(ix, await startsEmpty());
      if (downloaded) r = progress(ix, o);
    }
    const drawn = status().usable;
    r = r || await fileStep(ix, o);
    if (!drawn && status().usable) await readHome(ix, o.key, o.deadline); // the rows can be drawn now: the curated ones are wanted
    if (sGet(K.noSpace) != null) sDel(K.noSpace);
    logStep(o);
    return r;
  } catch (e) {
    logStep(o);
    if (e && e.code === "no_space") sSet(K.noSpace, 1);
    else if (sGet(K.noSpace) != null) sDel(K.noSpace); // failing for another reason now (offline): no longer "free up space"
    throw e;
  }
}

function logStep(o) {
  const total = Date.now() - o.t0;
  if (total < 300) return;
  const m = o.m;
  try { kino.log(`[mv] step ${total}ms download=${m.download}ms open=${m.open}ms upsert=${m.upsert}ms (${m.calls} calls, ${m.records} records)`); } catch { /* no log */ }
}

/**
 * Cheap and synchronous. ready: a catalog is on hand (also while a base is imported over it); importing: a base import is in
 * flight; inPlace: that import is over a complete catalog (nothing turns off); cursor/total: titles of the import.
 */
export function status() {
  const importBase = sGet(K.importBase);
  const importing = importBase != null;
  const have = sGet(K.seq) != null; // set by a finished base; a start from an empty catalog erases it
  const n = int(sGet(K.importPart)); // base files in: the lists, then each part
  let cursor = 0, total = 0;
  if (importing) {
    total = int(sGet(K.importTotal));
    const ix = storedIndex();
    const parts = ix && baseKey(ix) === importBase ? ix.base.parts : [];
    cursor = Math.min(total, titlesIn(parts, partsIn()));
  }
  // usable: the rows can be drawn. With a catalog on hand: its lists are of this plugin's format, or the new lists and part 1 are in;
  // without one: the lists and part 1 of this plugin's own import are in (the half lists of an older plugin's cut import never count).
  const stale = have && sGet(K.listsV) !== String(LISTS_V);
  const usable = have ? !stale || (importing && n >= 2) : importing && ownKey(importBase) && n >= 2;
  return { ready: have, importing, cursor, total, titles: int(sGet(K.titles)), noSpace: sGet(K.noSpace) != null, usable, inPlace: importing && have };
}

// ---- ahead of the person ----

const AHEAD_MS = 1500; // short: whoever opens the plugin waits behind this (measured on a Redmi: 6 s of spinner when it ran for 10)
const AHEAD_INDEX_MS = 3000;

/** The parts of a first import are still coming in: what may go on before the person asks for the rows. */
export function partsLeft() {
  const s = status();
  return !s.ready && nativeOn() && (!s.importing || s.cursor < s.total);
}

/**
 * The first import, before the person opens the plugin: the call that asks (one of Kino's own, at the install and at each start)
 * answers at once, and one short step goes on behind it: a part is in and Kino is already bringing the next one in by itself. Never the
 * lists, which are this plugin's own work (seconds on a slow TV). Never throws.
 */
export function importAhead() {
  // Kino answers as soon as the export does since 1.1.2; an older one would hold the answer until this ended
  if (!partsLeft() || !(String(kino.appVersion) >= "1.1.2")) return;
  (async () => {
    if (!storedIndex() && !(await ensureFresh({ timeoutMs: AHEAD_INDEX_MS, home: false }))) return;
    await step({ partsOnly: true, waitMs: 100, budgetMs: AHEAD_MS, indexTried: true });
  })().catch((e) => { try { kino.log("import ahead failed: " + ((e && (e.code || e.message)) || e)); } catch { /* no log */ } });
}
