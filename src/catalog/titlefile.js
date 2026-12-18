// One title's links, downloaded when the title is opened (README "The catalog"). Uses the global `kino`. The key and the
// links are never logged. A title file is at most ~104 KB sealed and ~703 KB unpacked.

import { HOSTS, REL, FILE_TIMEOUT_MS } from "./release.js";

const TITLE_HOSTS = HOSTS.filter((h) => h !== REL); // the Release holds no title files
const FLOOR_MS = 600000; // no new download of one title inside this
const MAX_RECORDS = 2000, MAX_SEALED = 300000, MAX_TEXT = 3000000, PROBE = 32, BATCH = 500;

const tried = new Map(); // id -> when it was last tried
const inflight = new Map(); // id -> the promise of the call in progress

/** For tests: forgets when each title was last downloaded (a new fake release starts with no floor). */
export const forgetTitles = () => tried.clear();

/** "t/07/107.enc" for a title id of 1 to 15 digits, else null. */
export function titlePath(id) {
  if (typeof id !== "string" || !/^\d{1,15}$/.test(id)) return null;
  return `t/${String(Number(id) % 100).padStart(2, "0")}/${id}.enc`;
}

/**
 * Make sure a title's links are stored. Never throws.
 * @returns {Promise<"fresh"|"updated"|"kept"|"missing">} fresh: nothing to do; updated: new blocks stored; kept: not
 *   current but blocks exist; missing: no blocks at all.
 */
export function ensureTitle(id, opts = {}) {
  const path = titlePath(id);
  if (!path) return Promise.resolve("missing");
  let p = inflight.get(id);
  if (!p) {
    p = run(id, path, opts || {}).catch(() => "missing").finally(() => inflight.delete(id));
    inflight.set(id, p);
  }
  return p;
}

const num = (x) => (Number.isFinite(x) ? x : 0);

async function local(id) {
  const rows = await kino.catalog.get([`t:${id}`, `v:${id}:0`, `e:${id}:0`]);
  const t = rows.find((r) => r.id === `t:${id}`) || null;
  const b0 = rows.find((r) => r.id !== `t:${id}`) || null;
  const sv = b0 && b0.data && b0.data.sv;
  return { t, have: !!b0, sv: typeof sv === "number" ? sv : null, fresh: !!(t && typeof sv === "number" && num(t.data && t.data.sv) <= sv) };
}

async function run(id, path, { force, timeoutMs = FILE_TIMEOUT_MS, key, hosts = TITLE_HOSTS }) {
  let st;
  try { st = await local(id); } catch { return "missing"; }
  if (!force && st.fresh) return "fresh";
  const now = Date.now(), last = tried.get(id);
  // either direction: a clock that jumped must not lock a title out
  if (last !== undefined && Math.abs(now - last) < FLOOR_MS) return st.have ? "kept" : "missing";
  try {
    const doc = await download(id, path, timeoutMs, key, hosts);
    if (!doc) return st.have ? "kept" : "missing"; // a failed download sets no floor
    tried.set(id, now);
    // raw can serve a previous copy: never replace newer blocks with older ones
    if (st.sv !== null && doc.sv <= st.sv) return st.fresh ? "fresh" : "kept";
    await store(id, doc, st);
    return "updated";
  } catch {
    try { return (await local(id)).have ? "kept" : "missing"; } catch { return "missing"; }
  }
}

/** The checked file of the first host that gives a valid one, or null. timeoutMs is for all hosts together. */
async function download(id, path, timeoutMs, key, hosts) {
  const end = Date.now() + Math.min(timeoutMs, FILE_TIMEOUT_MS);
  for (let h = 0; h < hosts.length; h++) {
    const left = Math.ceil(end - Date.now());
    if (left < 1) break;
    try { // a slow host gets only its share, so the next one still has time
      const r = await kino.fetch(hosts[h] + path, { timeoutMs: Math.max(1, Math.floor(left / (hosts.length - h))) });
      if (r.ok) return check(id, unseal(r.base64(), key));
    } catch { /* the next host */ }
  }
  return null;
}

// The first 16 base64 characters are exactly the 12 iv bytes, so the body is never copied into bytes here.
function unseal(b64, key) {
  if (typeof b64 !== "string" || b64.length < 40 || b64.length > MAX_SEALED) throw new Error("size");
  let gz = kino.crypto.decrypt("aes-256-gcm", {
    key: key === undefined ? kino.secret("catalogKey") : key, keyEncoding: "hex",
    iv: b64.slice(0, 16), ivEncoding: "base64", data: b64.slice(16), outputEncoding: "base64",
  });
  const text = kino.crypto.gunzip(gz);
  gz = null;
  if (text.length > MAX_TEXT) throw new Error("size");
  return JSON.parse(text);
}

/** The file's own records, cleaned, or a throw: one record of another title rejects the whole file. */
function check(id, doc) {
  const bad = () => new Error("bad title file");
  if (!doc || doc.v !== 1 || String(doc.i) !== id || !Number.isFinite(doc.sv) || !Array.isArray(doc.upsert) || doc.upsert.length > MAX_RECORDS) throw bad();
  const own = new RegExp(`^(t:${id}(:k\\d{1,4})?|[ve]:${id}:\\d{1,4})$`);
  const recs = doc.upsert.map((r) => {
    if (!r || typeof r.id !== "string" || !own.test(r.id) || !r.data || typeof r.data !== "object") throw bad();
    return { id: r.id, title: typeof r.title === "string" ? r.title : "", sort: Number.isFinite(r.sort) ? r.sort : Number(id), data: r.data };
  });
  const blocks = recs.filter((r) => r.id[0] !== "t");
  const prefix = blocks.length ? blocks[0].id[0] : "";
  const nums = new Set(blocks.map((r) => Number(r.id.slice(r.id.lastIndexOf(":") + 1))));
  const b0 = blocks.find((r) => r.id.endsWith(":0"));
  // blocks 0..n-1 exactly once each, and block 0 says which version of the title this is
  if (!blocks.length || blocks.some((r) => r.id[0] !== prefix) || nums.size !== blocks.length
    || !Array.from(blocks, (_, j) => nums.has(j)).every(Boolean) || !b0 || typeof b0.data.sv !== "number") throw bad();
  const field = prefix === "e" ? "eb" : "vb";
  // the stored count is the file's own: a reader going by t: finds every block the file had
  const rest = recs.map((r) => (r.id === `t:${id}` ? { ...r, data: { ...r.data, [field]: blocks.length } } : r)).filter((r) => r !== b0);
  return { sv: doc.sv, prefix, field, n: blocks.length, recs: rest, b0 };
}

async function store(id, c, st) {
  const { sv, prefix, field, n } = c;
  const writeT = !st.t || sv > num(st.t.data && st.t.data.sv);
  const out = c.recs.filter((r) => writeT || r.id[0] !== "t");
  // the local t: is newer and stays, but its count must cover the blocks now stored
  if (!writeT && num(st.t.data && st.t.data[field]) !== n) out.unshift({ ...st.t, data: { ...st.t.data, [field]: n } });
  out.push(c.b0); // block 0 carries sv: written last, a cut leaves the title not fresh
  for (let a = 0; a < out.length; a += BATCH) await kino.catalog.upsert(out.slice(a, a + BATCH));
  // an older install's count can differ from its real blocks: the larger of that and a short contiguous probe
  const old = Math.min(num(st.t && st.t.data && st.t.data[field]), MAX_RECORDS);
  const found = new Set((await kino.catalog.get(Array.from({ length: PROBE }, (_, j) => `${prefix}:${id}:${n + j}`))).map((r) => r.id));
  let run = 0;
  while (found.has(`${prefix}:${id}:${n + run}`)) run++;
  const gone = [];
  for (let j = n; j < Math.max(old, n + run); j++) gone.push(`${prefix}:${id}:${j}`);
  for (let a = 0; a < gone.length; a += BATCH) await kino.catalog.remove(gone.slice(a, a + BATCH));
}
