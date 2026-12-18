// Reading the catalog release (README "The catalog", "Sealed files"): index.json plain, every other file
// sha256-checked, AES-256-GCM decrypted and gunzipped. Uses the global `kino`. The key is never stored or logged.

/** Where the publisher's files live (README "The catalog"): raw first, the Release second. */
export const RAW = "https://raw.githubusercontent.com/xuper-plugin/megavideo-data/main/";
export const REL = "https://github.com/xuper-plugin/kino-plugin-megavideo/releases/download/catalog/";

export const INDEX_URL = "https://github.com/xuper-plugin/kino-plugin-megavideo/releases/download/catalog/index.json";

function fail(code, message) {
  return Object.assign(new Error(message || code), { code });
}

/** The schema-2 index (files in Kino's import format, for kino.catalog.importFile): the asset beside index.json. */
export const INDEX_V2_URL = INDEX_URL.replace(/index\.json$/, "index-v2.json");

// The files famili also publishes on each repo's `data` branch, served by raw.githubusercontent.com: no github.com 302 (it took
// 4-7 s in Kino; raw answers in ~0,06 s). The content-named parts and chunks are not there: they go straight to the Release.
const DATA_FILES = /^(index(-v2)?\.json|home-[0-9a-f]{6,64}\.json\.gz\.enc|home-screen\.json\.gz|colecciones\.json\.gz|live-[a-z]+\.json\.gz)$/;
const RAW_TIMEOUT_MS = 3000;
/** The raw.githubusercontent.com copy (`data` branch) of one of this account's Release assets, or null when it has none. */
export function rawOf(url) {
  const m = /^https:\/\/github\.com\/xuper-plugin\/([A-Za-z0-9._-]+)\/releases\/download\/[^/]+\/([^/?#]+)$/.exec(String(url));
  return m && DATA_FILES.test(m[2]) ? `https://raw.githubusercontent.com/xuper-plugin/${m[1]}/data/${m[2]}` : null;
}
/**
 * kino.fetch of a Release asset: its `data` copy by raw first (a short limit), the Release when raw fails, is slow or
 * answers anything but 2xx (a 404 while raw's 5-minute cache still has the old branch). Never throws more than kino.fetch.
 */
export async function fetchRelease(url, opts = {}) {
  const raw = rawOf(url);
  if (!raw) return kino.fetch(url, opts);
  const t0 = Date.now();
  const t = Math.min(RAW_TIMEOUT_MS, Math.floor((opts.timeoutMs || RAW_TIMEOUT_MS * 2) / 2));
  try { const r = await kino.fetch(raw, { ...opts, timeoutMs: t }); if (r.ok) return r; } catch { /* the Release next */ }
  if (!opts.timeoutMs) return kino.fetch(url, opts);
  // the Release gets what is left of the caller's limit (a step still ends inside Kino's 20 s), in tenths of a second
  const left = Math.min(opts.timeoutMs, Math.ceil((opts.timeoutMs - (Date.now() - t0)) / 100) * 100);
  return kino.fetch(url, { ...opts, timeoutMs: Math.max(1000, left) });
}

export const INDEX_TIMEOUT_MS = 8000;
export const FILE_TIMEOUT_MS = 15000; // a step (index, download, open) has to fail cleanly inside Kino's 20 s

/**
 * @param {{timeoutMs?:number}} [opts] timeoutMs: at most INDEX_TIMEOUT_MS (resolve asks less).
 * @returns {Promise<object|null>} the index, or null when it cannot be read.
 */
export async function fetchIndex({ timeoutMs = INDEX_TIMEOUT_MS } = {}) {
  try {
    const r = await fetchRelease(INDEX_URL, { timeoutMs: Math.min(INDEX_TIMEOUT_MS, timeoutMs) });
    if (!r.ok) return null;
    const ix = r.json();
    return ix && typeof ix === "object" && ix.base ? ix : null;
  } catch {
    return null;
  }
}

/** The schema-2 index, or null when there is none (not published yet, or unreadable): the caller falls back to index.json. */
export async function fetchIndexV2({ timeoutMs = INDEX_TIMEOUT_MS } = {}) {
  try {
    const r = await fetchRelease(INDEX_V2_URL, { timeoutMs: Math.min(INDEX_TIMEOUT_MS, timeoutMs) });
    if (!r.ok) return null;
    const ix = r.json();
    return ix && typeof ix === "object" && ix.schema === 2 && ix.base ? ix : null;
  } catch {
    return null;
  }
}

/**
 * Download one catalog file as published (still sealed): its body in base64, not checked yet (openFile checks it).
 * A refused answer is `download_failed` with its `status` (404: the file is gone from the release).
 * @param {{url:string}} file
 * @param {{timeoutMs?:number}} [opts] timeoutMs: at most FILE_TIMEOUT_MS.
 */
export async function fetchFile(file, { timeoutMs = FILE_TIMEOUT_MS } = {}) {
  const r = await fetchRelease(file.url, { timeoutMs: Math.min(FILE_TIMEOUT_MS, timeoutMs) });
  if (!r.ok) throw Object.assign(fail("download_failed", "download_failed " + r.status), { status: r.status });
  return r.base64();
}

/** Throws `bad_hash` when a sealed body (base64) is not the one the index names for `file`. */
export function checkFile(file, body) {
  if (kino.crypto.hash("sha256", body, { inputEncoding: "base64" }) !== file.sha256) throw fail("bad_hash");
}

/**
 * Verify, decrypt and unzip the sealed body (base64) of `file`; a body that is not the one the index names is
 * `bad_hash`, and is never decrypted.
 *
 * Memory (Kino's QuickJS heap is 64 MB): the sealed body and the gzip are let go as soon as the next stage has them, so
 * the unzipped text (and Kino's JSON-escaped copy of it) is never parsed beside them. Pass the body in a box
 * (`{ body }`) so the caller holds no reference either: the box is emptied here.
 * @param {{sha256:string, iv:string}} file
 * @param {string | {body: string | null}} body the sealed body, or a box holding it
 * @param {{key?:string}} [opts] key: hex AES-256 key (tests); the plugin leaves it out and the sealed secret is used.
 */
export function openFile(file, body, { key } = {}) {
  const box = body !== null && typeof body === "object" ? body : { body };
  body = null; // this frame's own reference (the caller's argument slot) goes too
  let lap = Date.now();
  const took = () => { const n = Date.now(), d = n - lap; lap = n; return d; };
  checkFile(file, /** @type {string} */ (box.body));
  const tCheck = took();
  let gz = kino.crypto.decrypt("aes-256-gcm", {
    key: key === undefined ? kino.secret("catalogKey") : key,
    keyEncoding: "hex", iv: file.iv, ivEncoding: "hex", data: box.body, outputEncoding: "base64",
  });
  box.body = null;
  const tDecrypt = took();
  let text = kino.crypto.gunzip(gz);
  gz = null;
  const tGunzip = took();
  const size = text.length;
  const doc = JSON.parse(text);
  text = null;
  const tParse = took();
  // where the time of an open goes (a device run reads these lines); quiet when it was quick
  if (tCheck + tDecrypt + tGunzip + tParse >= 300) {
    try { kino.log(`[mv] open ${file.sha256.slice(0, 8)} ${(size / 1e6).toFixed(1)}MB check=${tCheck}ms decrypt=${tDecrypt}ms gunzip=${tGunzip}ms parse=${tParse}ms`); } catch { /* no log */ }
  }
  return doc;
}

/**
 * Download, verify, decrypt and unzip one catalog file.
 * @param {{url:string, sha256:string, iv:string}} file
 * @param {{key?:string}} [opts] key: hex AES-256 key (tests); the plugin leaves it out and the sealed secret is used.
 */
export async function readFile(file, opts = {}) {
  return openFile(file, { body: await fetchFile(file) }, opts);
}
