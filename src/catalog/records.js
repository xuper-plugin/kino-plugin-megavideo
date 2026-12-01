// MegaVideo catalog format (README "File format") -> kino.catalog records. Pure: no `kino`, no Node APIs.
//
//   t:<i>        title: searchable `title`, data { k, t, o?, y?, tm?, im?, g?, ok?, p?, b?, vb | eb, e? | n? }
//   t:<i>:k<j>   a page of the episode-key list when it does not fit in t:<i> (data { e })
//   v:<i>:<n>    movie servers, data { s: [server] }
//   e:<i>:<n>    series servers, data { "S.E": [server] }, episodes in season/episode order
//
// server (stored) = [url, lang, qmask, kbps|null, referer|null, host]. Every record's data stays under LIMIT bytes
// (kino.catalog's hard limit is 4096):
//   - a server that alone does not fit in a block is dropped (counted in `stats.dropped` / the answer's `dropped`);
//   - a t: record that does not fit is reduced, in this order: its episode keys move to key pages, then it loses its
//     backdrop (b), original name (o), poster (p), IMDb id (im) and TMDB id (tm), one at a time, until it
//     fits. Its name (t) is always cut to 300 characters, as is the searchable title (kino.catalog's title limit).
// A malformed title, row or server (a preIndex out of range, say) is skipped and counted in `stats.skipped` / `skipped`:
// it never aborts its part or chunk. kino.catalog holds only titles with at least one server: a title left with none
// gets no records.

import { codesOf } from "../genres.js";

const LIMIT = 3900;
const KEY_LEN = 3000;
const MAX_TITLE = 300; // kino.catalog's title limit (characters)
const MAX_ID = 100; // so `t:<i>:k<j>` and `e:<i>:<n>` stay under kino.catalog's 128 characters

function utf8Len(s) {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c < 0xdc00) { n += 4; i++; }
    else n += 3;
  }
  return n;
}

const has = (v) => v !== undefined && v !== null && v !== "";
const bump = (stats, k) => { if (stats) stats[k] = (stats[k] || 0) + 1; };
const cut = (s, n) => String(s).slice(0, n).replace(/[\uD800-\uDBFF]$/, "");

/** A title id usable inside record ids, or null. */
function idOf(i) {
  if (typeof i !== "string" && typeof i !== "number") return null;
  const s = String(i);
  return s && s.length <= MAX_ID && !s.includes(":") ? s : null;
}

/** [preIndex, rest, flags, kbps?] -> stored server, or null when it is malformed (a preIndex out of range, say). */
function expandServer(pre, sv) {
  if (!Array.isArray(sv) || !Number.isInteger(sv[0]) || typeof sv[1] !== "string") return null;
  const p = pre[sv[0]];
  if (!Array.isArray(p) || typeof p[0] !== "string" || typeof p[1] !== "string") return null;
  const flags = String(sv[2] == null ? "?" : sv[2]);
  const q = parseInt(flags.slice(1) || "0", 36);
  const kbps = sv[3];
  return [p[0] + sv[1], flags.charAt(0) || "?", Number.isFinite(q) ? q : 0, typeof kbps === "number" ? kbps : null, p[2] || null, p[1]];
}

const picture = (img, pic) => (Array.isArray(pic) && typeof img[pic[0]] === "string" && typeof pic[1] === "string" ? img[pic[0]] + pic[1] : undefined);

// ok: 1 when the title has a server verified in the last 30 days (absent when not); g: an array of integer genre codes (at most
// 5, the category first; genres.js has the table). Both come from the catalog and change with it.
// l: the languages with an active server, letters in the fixed order "LES" (L latino, E castellano, S subtitulado); absent when unknown.
const META = ["o", "y", "tm", "im", "g", "ok", "l"];
const langs = (l) => (typeof l === "string" ? [..."LES"].filter((c) => l.includes(c)).join("") : "");

function metaOf(doc, t) {
  const m = { i: String(t.i), k: t.k === "s" ? "s" : "m", t: t.t == null ? "" : t.t };
  for (const f of META) if (has(t[f])) m[f] = t[f];
  if (m.ok) m.ok = 1; else delete m.ok; // 1 or absent, whatever the file says
  if (m.g !== undefined) { const g = codesOf(m.g); if (g.length) m.g = g; else delete m.g; } // an array of codes (genres.js); a text is ignored
  if (m.l !== undefined) { const l = langs(m.l); if (l) m.l = l; else delete m.l; }
  const p = picture(doc.img || [], t.p);
  const b = picture(doc.img || [], t.b);
  if (p) m.p = p;
  if (b) m.b = b;
  return m;
}

const seKey = (s, e) => `${s}.${e}`;
const num = (x) => { const n = Number(x); return Number.isFinite(n) ? n : 0; };

/** entries [[key, server], …] (same keys adjacent) -> data objects each under LIMIT bytes. */
function pack(entries, stats) {
  const blocks = [];
  let cur = null, len = 0;
  for (const [key, sv] of entries) {
    const svLen = utf8Len(JSON.stringify(sv));
    const keyLen = utf8Len(JSON.stringify(key)) + 3; // "key":[]
    if (2 + keyLen + svLen > LIMIT) { bump(stats, "dropped"); continue; } // alone it would not fit in a block
    const fresh = () => { cur = {}; len = 2; blocks.push(cur); };
    if (!cur) fresh();
    let cost = cur[key] ? 1 + svLen : (Object.keys(cur).length ? 1 : 0) + keyLen + svLen;
    if (len + cost > LIMIT && Object.keys(cur).length) {
      fresh();
      cost = keyLen + svLen;
    }
    (cur[key] ||= []).push(sv);
    len += cost;
  }
  return blocks;
}

/** The keys of packed blocks, in order, once each. */
function keysOf(blocks) {
  const seen = new Set();
  for (const b of blocks) for (const k of Object.keys(b)) seen.add(k);
  return [...seen];
}

/** Split keys into pages whose joined length stays under KEY_LEN (as HDFull's chunkKeys). */
function chunkKeys(keys) {
  const out = [];
  let cur = [], len = 0;
  for (const k of keys) {
    const add = (cur.length ? 1 : 0) + k.length;
    if (len + add > KEY_LEN && cur.length) { out.push(cur); cur = []; len = 0; }
    len += (cur.length ? 1 : 0) + k.length;
    cur.push(k);
  }
  if (cur.length) out.push(cur);
  return out;
}

const sortOf = (i) => { const n = Math.trunc(num(i)); return Number.isSafeInteger(n) ? n : 0; };

/**
 * A title's t: record and its key pages, from its metadata and its blocks: the one place a t: record is built, for a
 * base's titles and for the titles a chunk changes (metadata or servers).
 * @param {{i:string,k:string,t:string,o?,y?,tm?,im?,g?,p?,b?}} meta pictures already resolved; any other field is
 *   ignored, so a stored t: record's data with `i` added is a valid meta.
 * @param {{vb?:number, eb?:number, keys?:string[], pages?:number}} [opts] vb (movie) or eb (series): its block count;
 *   keys: a series' "S.E" list in order; pages: how many key pages it had before (its old `n`, 0 for none).
 * @returns {{ records: object[], remove: string[] }} records: t:<i> then its key pages; remove: the key pages it had
 *   and no longer needs (its key list shrank).
 */
export function titleRecord(meta, { vb = 0, eb = 0, keys = [], pages = 0 } = {}) {
  const id = idOf(meta && meta.i);
  if (!id) return { records: [], remove: [] };
  const sort = sortOf(id);
  const series = meta.k === "s";
  const data = { k: series ? "s" : "m", t: cut(meta.t == null ? "" : meta.t, MAX_TITLE) };
  for (const f of [...META, "p", "b"]) if (has(meta[f])) data[f] = meta[f];
  if (data.ok) data.ok = 1; else delete data.ok;
  if (data.g !== undefined) { const g = codesOf(data.g); if (g.length) data.g = g; else delete data.g; }
  if (data.l !== undefined) { const l = langs(data.l); if (l) data.l = l; else delete data.l; }
  // a year is a number or a short text (a bad one would get the whole upsert call refused)
  if (!((typeof data.y === "number" && Number.isFinite(data.y)) || (typeof data.y === "string" && data.y.length <= 10))) delete data.y;
  const extra = [];
  const toPages = () => {
    delete data.e;
    const list = chunkKeys(keys);
    data.n = list.length;
    list.forEach((p, j) => extra.push({ id: `t:${id}:k${j}`, title: "", sort, data: { e: p.join(",") } }));
  };
  if (series) {
    data.eb = eb;
    const joined = keys.join(",");
    if (utf8Len(joined) <= KEY_LEN) data.e = joined;
    else toPages();
  } else data.vb = vb;
  const fits = () => utf8Len(JSON.stringify(data)) <= LIMIT;
  if (!fits() && data.e) toPages();
  for (const f of ["b", "o", "p", "im", "tm"]) { if (fits()) break; delete data[f]; } // g (a few codes) stays: the lists are rebuilt from it
  const words = [data.t, meta.o && meta.o !== meta.t ? meta.o : null, data.y].filter(has).map(String);
  const remove = [];
  for (let j = data.n || 0; j < pages; j++) remove.push(`t:${id}:k${j}`);
  return { records: [{ id: `t:${id}`, title: cut(words.join(" "), MAX_TITLE), sort, data }, ...extra], remove };
}

/**
 * One title of a base -> its records (title first, then key pages, then server blocks); [] when the title is malformed
 * or has no server left. stats (optional): counts `dropped` (a server too big for a block) and `skipped` (malformed).
 */
export function titleRecords(doc, t, stats) {
  if (!t || typeof t !== "object" || !idOf(t.i)) { bump(stats, "skipped"); return []; }
  const pre = doc.pre || [];
  const id = String(t.i);
  const sort = sortOf(id);
  const meta = metaOf(doc, t);
  const entries = [];
  const add = (key, sv) => { const x = expandServer(pre, sv); if (x) entries.push([key, x]); else bump(stats, "skipped"); };
  let prefix;
  if (meta.k === "s") {
    prefix = "e";
    const eps = (Array.isArray(t.e) ? t.e : []).filter((x) => Array.isArray(x) && has(x[0]) && has(x[1]) && Array.isArray(x[2]));
    eps.sort((a, b) => num(a[0]) - num(b[0]) || num(a[1]) - num(b[1]));
    for (const [s, e, svs] of eps) for (const sv of svs) add(seKey(s, e), sv);
  } else {
    prefix = "v";
    for (const sv of Array.isArray(t.s) ? t.s : []) add("s", sv);
  }
  const blocks = pack(entries, stats);
  if (!blocks.length) return [];
  const { records } = titleRecord(meta, prefix === "e" ? { eb: blocks.length, keys: keysOf(blocks) } : { vb: blocks.length });
  return [...records, ...blocks.map((d, n) => ({ id: `${prefix}:${id}:${n}`, title: "", sort, data: d }))];
}

/**
 * A chunk -> title metadata (pictures resolved) and server changes (URLs resolved). Malformed titles and rows are left
 * out and counted in `skipped`.
 */
export function chunkChanges(doc) {
  const pre = doc.pre || [];
  let skipped = 0;
  const titles = [];
  for (const t of Array.isArray(doc.titles) ? doc.titles : []) {
    if (t && typeof t === "object" && idOf(t.i)) titles.push(metaOf(doc, t)); else skipped++;
  }
  const servers = [];
  for (const r of Array.isArray(doc.servers) ? doc.servers : []) {
    const sv = Array.isArray(r) && idOf(r[0]) && (r[1] == null) === (r[2] == null) ? expandServer(pre, [r[3], r[4], r[5], r[7]]) : null;
    if (!sv) { skipped++; continue; }
    const [url, lang, qmask, kbps, referer, host] = sv;
    servers.push({ titleId: String(r[0]), season: r[1] == null ? null : r[1], episode: r[2] == null ? null : r[2], url, lang, qmask, kbps, referer, host, alive: r[6] ? 1 : 0 });
  }
  return { titles, servers, skipped };
}

const ID = /^([ve]):(.+):(\d+)$/;

/**
 * kinds (optional): { titleId: "m" | "s" }, the kind of a title with no stored block yet (else guessed from its first
 * change); a change of the other kind is skipped.
 * blocks: EVERY stored v:/e: record ({ id, data }) of the titles the changes touch (others are ignored); a block left
 * out would be lost. Adds/updates servers by URL inside their title and episode, drops the `alive 0`, repacks each
 * touched title.
 * @returns {{ write: object[], remove: string[], counts: Object<string, number>, keys: Object<string, string[]>,
 *   dropped: number, skipped: number }}
 *   write: v:/e: records to store; remove: ids of blocks no longer needed; counts: blocks per touched title id (for
 *   vb/eb; 0 when it has no server left); keys: the "S.E" list of each touched series; dropped: servers too big for a
 *   block; skipped: changes whose kind is not the title's (an episode server for a movie, say).
 */
export function applyServers(blocks, changes, kinds = {}) {
  const stats = { dropped: 0, skipped: 0 };
  const byTitle = new Map(); // titleId -> { prefix, old: [{id,n,data}] }
  for (const b of blocks || []) {
    const m = ID.exec(b.id);
    if (!m) continue;
    let g = byTitle.get(m[2]);
    if (!g) byTitle.set(m[2], (g = { prefix: m[1], old: [] }));
    g.old.push({ id: b.id, n: Number(m[3]), data: b.data || {} });
  }
  const touched = new Map();
  for (const c of changes.servers || []) {
    const id = String(c.titleId);
    let list = touched.get(id);
    if (!list) touched.set(id, (list = []));
    list.push(c);
  }
  const write = [], remove = [], counts = {}, keys = {};
  for (const [tid, list] of touched) {
    const kind = kinds[tid] === "s" ? "e" : kinds[tid] === "m" ? "v" : list[0].season == null ? "v" : "e";
    const g = byTitle.get(tid) || { prefix: kind, old: [] };
    g.old.sort((a, b) => a.n - b.n);
    // once per URL inside its key: a chunk applied again after a cut (some blocks written, others not) adds nothing twice
    const entries = [], seen = new Set();
    for (const o of g.old) {
      for (const k of Object.keys(o.data)) {
        if (!Array.isArray(o.data[k])) continue;
        for (const sv of o.data[k]) {
          const u = k + "\n" + (Array.isArray(sv) ? sv[0] : "");
          if (!seen.has(u)) { seen.add(u); entries.push([k, sv]); }
        }
      }
    }
    for (const c of list) {
      if ((c.season == null) !== (g.prefix === "v")) { stats.skipped++; continue; }
      const key = c.season == null ? "s" : seKey(c.season, c.episode);
      const at = entries.findIndex((e) => e[0] === key && e[1][0] === c.url);
      if (!c.alive) { if (at >= 0) entries.splice(at, 1); continue; }
      const sv = [c.url, c.lang, c.qmask, c.kbps == null ? null : c.kbps, c.referer || null, c.host];
      if (at >= 0) entries[at] = [key, sv];
      else entries.push([key, sv]);
    }
    if (g.prefix === "e") {
      // stable sort by season/episode so one episode's servers are adjacent and in order
      const order = [];
      for (const [k] of entries) if (!order.includes(k)) order.push(k);
      const rank = (k) => { const [s, e] = k.split("."); return [num(s), num(e)]; };
      order.sort((a, b) => { const x = rank(a), y = rank(b); return x[0] - y[0] || x[1] - y[1]; });
      const grouped = [];
      for (const k of order) for (const e of entries) if (e[0] === k) grouped.push(e);
      entries.length = 0;
      entries.push(...grouped);
    }
    const packed = pack(entries, stats);
    if (g.prefix === "e") keys[tid] = keysOf(packed);
    counts[tid] = packed.length;
    packed.forEach((d, n) => write.push({ id: `${g.prefix}:${tid}:${n}`, title: "", sort: sortOf(tid), data: d }));
    for (const o of g.old) if (o.n >= packed.length) remove.push(o.id);
  }
  return { write, remove, counts, keys, dropped: stats.dropped, skipped: stats.skipped };
}
