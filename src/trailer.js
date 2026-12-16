// The title's trailer, from API KIMDb (door "imdb"). Any failure is null: Kino then shows no trailer button.
import { titles } from "./data/rows.js";

const asNum = (v) => (Number.isFinite(Number(v)) ? Number(v) : undefined);

async function lookup(ref) {
  const r = /^([ms]):([^:]+)$/.exec(String(ref || ""));
  if (!r) return null;
  const [m] = await titles([r[2]]);
  if (!m || m.k !== r[1]) return null;
  let id = /^tt\d{5,10}$/.test(String(m.im || "")) ? m.im : null;
  if (!id) {
    const tmdb = asNum(m.tm);
    if (!(tmdb > 0)) return null;
    const f = await kino.plugins.call("imdb", "fromTmdb", { tmdb, kind: r[1] === "s" ? "series" : "movie" });
    id = f && f.id;
  }
  if (!id) return null;
  const a = await kino.plugins.call("imdb", "trailer", { id });
  if (!a) return null;
  const sources = Array.isArray(a.sources) && a.sources.length ? a.sources : a.url ? [{ url: a.url, ...(a.mime ? { mime: a.mime } : {}) }] : [];
  if (!sources.length) return null;
  return {
    sources,
    ...(asNum(a.expiresInSeconds) > 0 ? { expiresInSeconds: Number(a.expiresInSeconds) } : {}),
    ...(a.thumbnail ? { thumbnail: a.thumbnail } : {}),
    title: a.name || m.t,
  };
}

// No own time cap: Kino's sandbox has no setTimeout, and Kino ends the call at 10 s (a timeout is just no trailer).
export async function trailer(ref) {
  try { return await lookup(ref); } catch { return null; }
}
