// What Kino's Android home-screen widget shows (apiVersion 35, `homeWidget`): the plugin's `widget()` export. Kino calls it in the
// background (20 s, no screen), so it answers from what is stored (the history, the curated rows, the local catalog): no network.
import { isEs, hiddenSet, seenList, curatedRows, titles, card, latestBadge } from "./data/rows.js";

export const WIDGET_MAX = 6;
/** The capability the manifest declares for Kino to call widget(). */
export const WIDGET_CAPABILITY = "homeWidget";
/** The hosts of the manifest's `hosts` (a test keeps them equal): a widget picture is offered only on one of them. */
export const WIDGET_HOSTS = ["github.com", "release-assets.githubusercontent.com", "objects.githubusercontent.com", "image.tmdb.org"];

const cut = (s, n) => (String(s).length > n ? String(s).slice(0, n) : String(s));
const hostOk = (url) => { const m = /^https:\/\/([^/:?#]+)[/:?#]?/i.exec(String(url)); return !!m && url.length <= 2048 && WIDGET_HOSTS.includes(m[1].toLowerCase()); };
const badge = (s, e) => (isEs() ? "T" : "S") + `${s} · E${e}`;

/** The widget's pictures: `image` (the poster, else the backdrop when only that is on a declared host) and `backdrop` (Kino's slider). */
const pictures = (c) => {
  const image = hostOk(c.poster) ? c.poster : hostOk(c.backdrop) ? c.backdrop : "";
  return { ...(image ? { image } : {}), ...(hostOk(c.backdrop) ? { backdrop: c.backdrop } : {}) };
};

/** `{ title, items }` for the widget: Seguir viendo; else Nuevos capítulos; else Tendencias; `items` empty when there is nothing. */
export async function widget() {
  const ES = isEs();
  const hidden = hiddenSet();
  const history = seenList().filter((x) => !hidden.has(x.id)).slice(0, WIDGET_MAX * 2);
  let name = ES ? "Seguir viendo en Kino" : "Continue watching on Kino";
  let ids = history.map((x) => x.id);
  let sub = (m) => { const x = history.find((h) => h.id === m.i); return x && x.kind === "s" && Number.isFinite(x.s) && Number.isFinite(x.e) ? badge(x.s, x.e) : ""; };
  if (!ids.length) {
    const row = (r) => curatedRows().find((x) => x.r === r);
    const r4 = row(4), r1 = row(1);
    const pick = r4 && r4.ids.length ? r4 : r1;
    name = pick === r4 ? (ES ? "Nuevos capítulos" : "New episodes") : ES ? "Tendencias" : "Trending";
    ids = pick ? pick.ids.map(String).filter((i) => !hidden.has(i)).slice(0, WIDGET_MAX * 2) : [];
    sub = (m) => (pick === r4 ? latestBadge(m) : "");
  }
  const byId = new Map((await titles(ids)).map((m) => [m.i, m]));
  const items = [];
  for (const id of ids) {
    const m = byId.get(String(id));
    if (!m || m.adult === true || !m.t) continue;
    const c = card(m);
    const subtitle = sub(m);
    items.push({ title: cut(m.t, 60), ...(subtitle ? { subtitle: cut(subtitle, 60) } : {}), ...pictures(c), ref: c.ref, kind: c.kind, id: c.id });
    if (items.length >= WIDGET_MAX) break;
  }
  return { title: cut(name, 40), items };
}
