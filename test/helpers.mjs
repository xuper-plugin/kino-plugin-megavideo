// Shared by the catalog tests: an encrypted fake release served through the kit's fetch.
import { createCipheriv, createHash, randomBytes } from "node:crypto";
import { gzipSync } from "node:zlib";

export const KEY = randomBytes(32);
export const key = KEY.toString("hex");
export const REL = "https://github.com/xuper-plugin/kino-plugin-megavideo/releases/download/catalog/";


export function seal(doc) {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", KEY, iv);
  const body = Buffer.concat([c.update(gzipSync(JSON.stringify(doc))), c.final(), c.getAuthTag()]);
  return { body, iv: iv.toString("hex"), sha256: createHash("sha256").update(body).digest("hex") };
}

/** A release in memory: its files by name, its index, and how many times each name was fetched. */
export function release() {
  const files = new Map();
  const tamper = new Set();
  let fetches = {};
  let index = null;
  const fetchImpl = async (url) => {
    const name = String(url).slice(REL.length);
    fetches[name] = (fetches[name] || 0) + 1;
    if (name === "index.json") return new Response(JSON.stringify(index), { status: 200, headers: { "content-type": "application/json" } });
    let body = files.get(name);
    if (!body) return new Response("missing", { status: 404 });
    if (tamper.has(name)) { body = Buffer.from(body); body[3] ^= 1; }
    return new Response(body, { status: 200, headers: { "content-type": "application/octet-stream" } });
  };
  return {
    fetchImpl, tamper,
    put(name, doc, extra = {}) { const s = seal(doc); files.set(name, s.body); return { name, url: REL + name, sha256: s.sha256, bytes: s.body.length, iv: s.iv, ...extra }; },
    setIndex(ix) { index = ix; },
    get index() { return index; },
    get fetches() { return fetches; },
    reset() { fetches = {}; },
  };
}
