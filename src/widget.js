// What Kino's Android home-screen widget shows (apiVersion 35, `homeWidget`): the plugin's `widget()` export. Kino calls it in the
// background (20 s, no screen), so it answers from what is stored (the history, the curated rows, the local catalog): no network.
import { isEs, stored, hiddenSet, seenList, curatedRows, titles, card } from "./data/rows.js";

export const WIDGET_MAX = 6;
/** The capability the manifest declares for Kino to call widget(). */
export const WIDGET_CAPABILITY = "homeWidget";
/** The hosts of the manifest's `hosts` (a test keeps them equal): a widget picture is offered only on one of them. */
export const WIDGET_HOSTS = ["github.com", "release-assets.githubusercontent.com", "objects.githubusercontent.com", "image.tmdb.org", "imdb-video.media-imdb.com"];

const cut = (s, n) => (String(s).length > n ? String(s).slice(0, n) : String(s));
const hostOk = (url) => { const m = /^https:\/\/([^/:?#]+)[/:?#]?/i.exec(String(url)); return !!m && url.length <= 2048 && WIDGET_HOSTS.includes(m[1].toLowerCase()); };
const badge = (s, e) => (isEs() ? "T" : "S") + `${s} · E${e}`;

/** The widget's pictures: `image` (the poster, else the backdrop when only that is on a declared host) and `backdrop` (Kino's slider). */
const pictures = (c) => {
  const image = hostOk(c.poster) ? c.poster : hostOk(c.backdrop) ? c.backdrop : "";
  return { ...(image ? { image } : {}), ...(hostOk(c.backdrop) ? { backdrop: c.backdrop } : {}) };
};

/** `{ title, items }` for the widget: Seguir viendo; else "Populares en Kino": the curated Tendencias (row 1), else the most watched (rows 7 and 8), else the newest; `items` empty when there is nothing. */
export async function widget() {
  const ES = isEs();
  const hidden = hiddenSet();
  const history = seenList().filter((x) => !hidden.has(x.id)).slice(0, WIDGET_MAX * 2);
  let name = ES ? "Seguir viendo en Kino" : "Continue watching on Kino";
  const rows = curatedRows();
  const of = (...rs) => rs.flatMap((r) => (rows.find((x) => x.r === r) || { ids: [] }).ids).map(String);
  // the history; else the popular lists in order, the first that gives titles the catalog has
  const lists = history.length ? [history.map((x) => x.id)] : [of(1), of(7, 8), [...stored("recentM", []), ...stored("recentS", [])].map(String)];
  if (!history.length) name = ES ? "Populares en Kino" : "Popular on Kino";
  const sub = (m) => { const x = history.find((h) => h.id === m.i); return x && x.kind === "s" && Number.isFinite(x.s) && Number.isFinite(x.e) ? badge(x.s, x.e) : ""; };
  const items = [];
  for (const list of lists) {
    const ids = [...new Set(list)].filter((i) => !hidden.has(i)).slice(0, WIDGET_MAX * 2);
    const byId = new Map((await titles(ids)).map((m) => [m.i, m]));
    for (const id of ids) {
      const m = byId.get(String(id));
      if (!m || m.adult === true || !m.t) continue;
      const c = card(m);
      const subtitle = sub(m);
      items.push({ title: cut(m.t, 60), ...(subtitle ? { subtitle: cut(subtitle, 60) } : {}), ...pictures(c), ref: c.ref, kind: c.kind, id: c.id });
      if (items.length >= WIDGET_MAX) break;
    }
    if (items.length) break;
  }
  return { title: cut(name, 40), items };
}
