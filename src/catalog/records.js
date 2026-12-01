// MegaVideo catalog format (README "File format") -> kino.catalog records. Pure: no `kino`, no Node APIs.
//
//   t:<i>        title: searchable `title`, data { k, t, o?, y?, tm?, im?, g?, p?, b?, vb | eb, e? | n? }
//   t:<i>:k<j>   a page of the episode-key list when it does not fit in t:<i> (data { e })
//   v:<i>:<n>    movie servers, data { s: [server] }
//   e:<i>:<n>    series servers, data { "S.E": [server] }, episodes in season/episode order
//
// server (stored) = [url, lang, qmask, kbps|null, referer|null, host]. Every record's data stays under LIMIT bytes
// (kino.catalog's hard limit is 4096).

const LIMIT = 3900;
const KEY_LEN = 3000;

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

/** [preIndex, rest, flags, kbps?] -> stored server. */
function expandServer(pre, sv) {
  const p = pre[sv[0]];
  const flags = String(sv[2] == null ? "?" : sv[2]);
  const q = parseInt(flags.slice(1) || "0", 36);
  const kbps = sv[3];
  return [p[0] + sv[1], flags.charAt(0) || "?", Number.isFinite(q) ? q : 0, typeof kbps === "number" ? kbps : null, p[2] || null, p[1]];
}

const picture = (img, pic) => (Array.isArray(pic) && img[pic[0]] !== undefined ? img[pic[0]] + pic[1] : undefined);

function metaOf(doc, t) {
  const m = { i: t.i, k: t.k, t: t.t };
  for (const f of ["o", "y", "tm", "im", "g"]) if (has(t[f])) m[f] = t[f];
  const p = picture(doc.img || [], t.p);
  const b = picture(doc.img || [], t.b);
  if (p) m.p = p;
  if (b) m.b = b;
  return m;
}

const seKey = (s, e) => `${s}.${e}`;
const num = (x) => { const n = Number(x); return Number.isFinite(n) ? n : 0; };

/** entries [[key, server], …] (same keys adjacent) -> data objects each under LIMIT bytes. */
function pack(entries) {
  const blocks = [];
  let cur = null, len = 0;
  for (const [key, sv] of entries) {
    const svLen = utf8Len(JSON.stringify(sv));
    const keyLen = utf8Len(JSON.stringify(key)) + 3; // "key":[]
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

const sortOf = (i) => num(i);

/** One title of a base -> its records (title first, then key pages, then server blocks). */
export function titleRecords(doc, t) {
  const pre = doc.pre || [];
  const sort = sortOf(t.i);
  const data = metaOf(doc, t);
  delete data.i;
  const words = [t.t, t.o && t.o !== t.t ? t.o : null, t.y].filter(has);
  const extra = [];
  let blocks, prefix;
  if (t.k === "s") {
    prefix = "e";
    const eps = (t.e || []).slice().sort((a, b) => num(a[0]) - num(b[0]) || num(a[1]) - num(b[1]));
    const entries = [];
    const keys = [];
    for (const [s, e, svs] of eps) {
      const key = seKey(s, e);
      if (!keys.includes(key)) keys.push(key);
      for (const sv of svs) entries.push([key, expandServer(pre, sv)]);
    }
    blocks = pack(entries);
    data.eb = blocks.length;
    const joined = keys.join(",");
    if (utf8Len(joined) <= KEY_LEN) data.e = joined;
    else {
      const pages = chunkKeys(keys);
      data.n = pages.length;
      pages.forEach((p, j) => extra.push({ id: `t:${t.i}:k${j}`, title: "", sort, data: { e: p.join(",") } }));
    }
  } else {
    prefix = "v";
    blocks = pack((t.s || []).map((sv) => ["s", expandServer(pre, sv)]));
    data.vb = blocks.length;
  }
  return [
    { id: `t:${t.i}`, title: words.join(" "), sort, data },
    ...extra,
    ...blocks.map((d, n) => ({ id: `${prefix}:${t.i}:${n}`, title: "", sort, data: d })),
  ];
}

/** A chunk -> title metadata (pictures resolved) and server changes (URLs resolved). */
export function chunkChanges(doc) {
  const pre = doc.pre || [];
  return {
    titles: (doc.titles || []).map((t) => metaOf(doc, t)),
    servers: (doc.servers || []).map((r) => {
      const [url, lang, qmask, kbps, referer, host] = expandServer(pre, [r[3], r[4], r[5], r[7]]);
      return { titleId: r[0], season: r[1] == null ? null : r[1], episode: r[2] == null ? null : r[2], url, lang, qmask, kbps, referer, host, alive: r[6] ? 1 : 0 };
    }),
  };
}

const ID = /^([ve]):(.+):(\d+)$/;

/**
 * blocks: the stored v:/e: records ({ id, data }) of the titles the changes touch (others are ignored).
 * Adds/updates servers by URL inside their title and episode, drops the `alive 0`, repacks each touched title.
 * @returns {{ write: object[], remove: string[], counts: Object<string, number>, keys: Object<string, string[]> }}
 *   write: v:/e: records to store; remove: ids of blocks no longer needed; counts: blocks per title id (for vb/eb);
 *   keys: the "S.E" list of each touched series.
 */
export function applyServers(blocks, changes) {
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
    const g = byTitle.get(tid) || { prefix: list[0].season == null ? "v" : "e", old: [] };
    g.old.sort((a, b) => a.n - b.n);
    const entries = [];
    for (const o of g.old) for (const k of Object.keys(o.data)) for (const sv of o.data[k]) entries.push([k, sv]);
    for (const c of list) {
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
      keys[tid] = order;
    }
    const packed = pack(entries);
    counts[tid] = packed.length;
    packed.forEach((d, n) => write.push({ id: `${g.prefix}:${tid}:${n}`, title: "", sort: sortOf(tid), data: d }));
    for (const o of g.old) if (o.n >= packed.length) remove.push(o.id);
  }
  return { write, remove, counts, keys };
}
