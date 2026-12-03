// Files the resolver serves as byte parts (kind "bytes"): the plugin is Kino's byteSource and reads them itself.
// The file is the concatenation of `parts`; its first `head.length` bytes are AES-CTR encrypted, the rest is plain.

const KEEP = 20; // descriptors kept in storage (the most recent ones)
const INDEX = "bf:index";
const READ_TIMEOUT_MS = 20000;
const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

const isHttp = (u) => typeof u === "string" && /^https?:\/\/\S+$/i.test(u);

/** The stream's `bytes` field checked and cleaned, or null. */
export function cleanBytes(b) {
  if (!b || typeof b !== "object") return null;
  const { parts, partSize, size, mime, head, sora } = b;
  let so = null;
  if (sora !== undefined && sora !== null) {
    if (typeof sora !== "object" || !isHttp(sora.base) || typeof sora.path !== "string" || sora.path.length > 300) return null;
    if (typeof sora.key !== "string" || !/^([0-9a-fA-F]{2})+$/.test(sora.key) || typeof sora.iv !== "string" || !/^([0-9a-fA-F]{2})+$/.test(sora.iv)) return null;
    if (!Array.isArray(parts) || parts.length) return null;
    so = { base: sora.base, path: sora.path, key: sora.key, iv: sora.iv };
  } else if (!Array.isArray(parts) || !parts.length || !parts.every(isHttp)) return null;
  if (!Number.isInteger(partSize) || partSize <= 0 || !Number.isInteger(size) || size <= 0) return null;
  if (typeof mime !== "string" || !/^[a-z]+\/[A-Za-z0-9.+-]{1,100}$/.test(mime)) return null;
  const n = so ? Math.ceil(size / partSize) : parts.length;
  if (size > partSize * n || size <= partSize * (n - 1)) return null;
  let h = null;
  if (head !== undefined && head !== null) {
    if (typeof head !== "object" || !Number.isInteger(head.length) || head.length <= 0 || head.length > size) return null;
    if (typeof head.alg !== "string" || typeof head.key !== "string" || typeof head.iv !== "string") return null;
    h = { length: head.length, alg: head.alg, key: head.key, iv: head.iv };
  }
  return { parts: parts.slice(), partSize, size, mime, head: h, ...(so ? { sora: so } : {}) };
}

function fnv(s) {
  let h = 0x811c9dc5, g = 0x811c9dc5 ^ 0x5bd1e995;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h ^= c; h = Math.imul(h, 0x01000193) >>> 0;
    g ^= c; g = Math.imul(g, 0x01000193) >>> 0; g = (g + i) >>> 0;
  }
  return h.toString(16).padStart(8, "0") + g.toString(16).padStart(8, "0");
}

/** Stores the descriptor ({ ...cleanBytes, headers }) under a short key and returns the key (the stream's handle). */
export function saveDescriptor(d) {
  const json = JSON.stringify(d);
  const key = "bf:" + fnv(json);
  let list = [];
  try { list = JSON.parse(kino.storage.get(INDEX) || "[]"); } catch { list = []; }
  if (!Array.isArray(list)) list = [];
  list = list.filter((k) => k !== key);
  kino.storage.set(key, json);
  list.push(key);
  while (list.length > KEEP) { try { kino.storage.remove(list.shift()); } catch { /* already gone */ } }
  kino.storage.set(INDEX, JSON.stringify(list));
  return key;
}

function loadDescriptor(handle) {
  const h = String(handle || "");
  if (!/^bf:[0-9a-f]{16}$/.test(h)) return null;
  try { const raw = kino.storage.get(h); return raw ? JSON.parse(raw) : null; } catch { return null; }
}

function fromB64(s) {
  const clean = String(s).replace(/[^A-Za-z0-9+/]/g, "");
  const out = new Uint8Array(Math.floor(clean.length * 3 / 4));
  let o = 0, acc = 0, bits = 0;
  for (let i = 0; i < clean.length; i++) {
    acc = (acc << 6) | B64.indexOf(clean[i]); bits += 6;
    if (bits >= 8) { bits -= 8; out[o++] = (acc >> bits) & 255; acc &= (1 << bits) - 1; }
  }
  return out.subarray(0, o);
}

function toB64(u) {
  let s = "";
  const n = u.length;
  for (let i = 0; i < n; i += 3) {
    const a = u[i], b = i + 1 < n ? u[i + 1] : 0, c = i + 2 < n ? u[i + 2] : 0;
    s += B64[a >> 2] + B64[((a & 3) << 4) | (b >> 4)] + (i + 1 < n ? B64[((b & 15) << 2) | (c >> 6)] : "=") + (i + 2 < n ? B64[c & 63] : "=");
  }
  return s;
}

/** URL of part i: listed, or computed (sora): B64NP(ascii of B64NP(AES-CTR(path + i))). */
export function partUrl(d, i) {
  if (!d.sora) return d.parts[i];
  const s = d.sora;
  const noPad = (t) => t.replace(/=+$/, "");
  const inner = noPad(kino.crypto.encrypt("aes-256-ctr", { key: s.key, keyEncoding: "hex", iv: s.iv, ivEncoding: "hex", data: s.path + i, inputEncoding: "utf8", outputEncoding: "base64" }));
  return s.base + noPad(toB64(Uint8Array.from(inner, (c) => c.charCodeAt(0))));
}

/** Bytes [a, b) of part i as they are on the CDN (no decryption), as a base64 string. */
async function partRange(d, i, a, b) {
  const base = i * d.partSize;
  let res;
  try { res = await kino.fetch(partUrl(d, i), { headers: { ...d.headers, Range: `bytes=${a - base}-${b - base - 1}` }, timeoutMs: READ_TIMEOUT_MS }); }
  catch { throw kino.error("unavailable", "part " + i + " not reachable"); }
  if (!res || !res.ok) throw kino.error("unavailable", "part " + i + " answered " + (res && res.status));
  return res.base64();
}

/** File bytes [a, b) as one array (several parts when it crosses a boundary). */
async function fileRange(d, a, b) {
  const P = d.partSize;
  const pieces = [];
  for (let i = Math.floor(a / P); i <= Math.floor((b - 1) / P); i++) pieces.push(fromB64(await partRange(d, i, Math.max(a, i * P), Math.min(b, (i + 1) * P))));
  if (pieces.length === 1) return pieces[0];
  const out = new Uint8Array(pieces.reduce((s, p) => s + p.length, 0));
  let o = 0;
  for (const p of pieces) { out.set(p, o); o += p.length; }
  return out;
}

/** Kino's byteSource read: { bytes: base64 } of [offset, offset + length), fewer only at the end of the file. */
export async function readBytes({ handle, offset, length } = {}) {
  const d = loadDescriptor(handle);
  if (!d) throw kino.error("not_found", "unknown byte handle");
  const start = Number(offset) || 0;
  const end = Math.min(start + (Number(length) || 0), d.size);
  if (start >= end) return { bytes: "" };
  const P = d.partSize;
  const hl = d.head ? d.head.length : 0;
  // fast path: one part, no encrypted byte: the CDN's answer goes back as it is
  if (Math.floor(start / P) === Math.floor((end - 1) / P) && start >= hl) return { bytes: await partRange(d, Math.floor(start / P), start, end) };
  const segs = [];
  let from = start;
  if (start < hl) { // CTR counts from the start of the file: the head is read from 0 and decrypted whole
    const he = Math.min(hl, end);
    const enc = await fileRange(d, 0, he);
    let plain;
    try {
      plain = fromB64(kino.crypto.decrypt(d.head.alg, { key: d.head.key, keyEncoding: "hex", iv: d.head.iv, ivEncoding: "hex", data: toB64(enc), inputEncoding: "base64", outputEncoding: "base64" }));
    } catch { throw kino.error("unavailable", "head not decryptable"); }
    segs.push(plain.subarray(start));
    from = he;
  }
  if (from < end) segs.push(await fileRange(d, from, end));
  const out = new Uint8Array(segs.reduce((s, p) => s + p.length, 0));
  let o = 0;
  for (const s of segs) { out.set(s, o); o += s.length; }
  if (out.length !== end - start) throw kino.error("unavailable", "short read");
  return { bytes: toB64(out) };
}
