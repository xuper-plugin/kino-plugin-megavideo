// Reading the catalog release (README "The catalog", "Sealed files"): index.json plain, every other file
// sha256-checked, AES-256-GCM decrypted and gunzipped. Uses the global `kino`. The key is never stored or logged.

export const INDEX_URL = "https://github.com/xuper-plugin/kino-plugin-megavideo/releases/download/catalog/index.json";

function fail(code, message) {
  return Object.assign(new Error(message || code), { code });
}

/** @returns {Promise<object|null>} the index, or null when it cannot be read. */
export async function fetchIndex() {
  try {
    const r = await kino.fetch(INDEX_URL, { timeoutMs: 30000 });
    if (!r.ok) return null;
    const ix = r.json();
    return ix && typeof ix === "object" && ix.base ? ix : null;
  } catch {
    return null;
  }
}

/** Download one catalog file as published (still sealed): its body in base64, not checked yet (openFile checks it). */
export async function fetchFile(file) {
  const r = await kino.fetch(file.url, { timeoutMs: 60000 });
  if (!r.ok) throw fail("download_failed", "download_failed " + r.status);
  return r.base64();
}

/** Throws `bad_hash` when a sealed body (base64) is not the one the index names for `file`. */
export function checkFile(file, body) {
  if (kino.crypto.hash("sha256", body, { inputEncoding: "base64" }) !== file.sha256) throw fail("bad_hash");
}

/**
 * Verify, decrypt and unzip the sealed body (base64) of `file`; a body that is not the one the index names is
 * `bad_hash`, and is never decrypted.
 * @param {{sha256:string, iv:string}} file
 * @param {string} body
 * @param {{key?:string}} [opts] key: hex AES-256 key (tests); the plugin leaves it out and the sealed secret is used.
 */
export function openFile(file, body, { key } = {}) {
  checkFile(file, body);
  const gz = kino.crypto.decrypt("aes-256-gcm", {
    key: key === undefined ? kino.secret("catalogKey") : key,
    keyEncoding: "hex", iv: file.iv, ivEncoding: "hex", data: body, outputEncoding: "base64",
  });
  return JSON.parse(kino.crypto.gunzip(gz));
}

/**
 * Download, verify, decrypt and unzip one catalog file.
 * @param {{url:string, sha256:string, iv:string}} file
 * @param {{key?:string}} [opts] key: hex AES-256 key (tests); the plugin leaves it out and the sealed secret is used.
 */
export async function readFile(file, opts = {}) {
  return openFile(file, await fetchFile(file), opts);
}
