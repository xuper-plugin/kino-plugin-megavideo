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

/** One title's file as the publisher seals it: iv + ciphertext + tag, no hash (the index does not list it). */
export function sealTitle(doc) {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", KEY, iv);
  return Buffer.concat([iv, c.update(gzipSync(JSON.stringify(doc))), c.final(), c.getAuthTag()]);
}

/** A release in memory: its files by name, its index, and how many times each name was fetched. */
export function release() {
  const files = new Map();
  const tamper = new Set();
  let fetches = {};
  let index = null;
  const fetchImpl = async (url) => {
    // the `data` copy by raw (src/catalog/release.js fetchRelease): not in this fake, so every read falls back to the Release
    if (String(url).startsWith("https://raw.githubusercontent.com/")) return new Response("not in this fake", { status: 404 });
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

/** Genre codes (src/genres.js) from the names the tests read better with: gc("Anime, Acción") = [1, 10]. */
export const CODE = { Anime: 1, Dorama: 2, Doramas: 2, Documental: 3, Animados: 4, Donghua: 5, "Acción": 10, Aventura: 11, "Animación": 12, Comedia: 13, Crimen: 14, Drama: 15, Familia: 16, "Fantasía": 17, Historia: 18, Terror: 19, "Música": 20, Misterio: 21, Romance: 22 };
export const gc = (s) => String(s).split(",").map((x) => CODE[x.trim()]);
