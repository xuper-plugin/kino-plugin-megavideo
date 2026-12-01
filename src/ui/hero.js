// The Cine hero: a carousel of the featured titles, edge to edge under the floating controls, with the title, a line about it and
// the two buttons ("Ver ahora" plays, "Más info" opens the title page). The slides come from the curated Tendencias row, or from
// the newest titles with a backdrop when the curated rows are missing.
import { caps } from "./caps.js";
import { nameOf } from "../genres.js";

export const MAX_HERO = 5;
export const HERO_H = 480; // dp, on Kino's size scale
const KIND_ROW = { m: "home.2", s: "home.3" };
const KIND_NAME = { movie: ["Película", "Movie"], series: ["Serie", "Series"] };

/** The curated row a section reads: its own kind's (Tendencias de películas / series), else the mixed Tendencias, filtered by the kind. */
export function trendingOf(data, kind) {
  const rows = data && Array.isArray(data.rows) ? data.rows : [];
  const want = kind === "m" ? "movie" : kind === "s" ? "series" : null;
  for (const id of [KIND_ROW[kind], "home.1"]) {
    const row = id && rows.find((r) => r.id === id);
    const items = row ? row.items.filter((c) => !want || c.kind === want) : [];
    if (items.length) return items;
  }
  return [];
}

/**
 * Up to MAX_HERO slides: the first titles of the curated Tendencias row with a backdrop; the newest titles with a backdrop when
 * that gives none. `{ id, ref, kind, title, sub, subEn, backdrop, tag, tagEn }`.
 */
export function heroSlides(data, kind) {
  const want = kind === "m" ? "movie" : kind === "s" ? "series" : null;
  const withPic = (l) => l.filter((c) => c && c.backdrop);
  let list = withPic(trendingOf(data, kind));
  let curated = list.length > 0;
  if (!curated) list = withPic((data && Array.isArray(data.fresh) ? data.fresh : []).filter((c) => !want || c.kind === want));
  const genre = data && data.genre ? data.genre : {};
  return list.slice(0, MAX_HERO).map((c, i) => {
    const [kes, ken] = KIND_NAME[c.kind] || KIND_NAME.movie;
    const g = genre[c.id] ? genre[c.id] : 0;
    return {
      id: c.id, ref: c.ref, kind: c.kind, title: c.title, backdrop: c.backdrop, g,
      sub: [kes, c.year, g ? nameOf(g, true) : null].filter(Boolean).join(" · "),
      subEn: [ken, c.year, g ? nameOf(g, false) : null].filter(Boolean).join(" · "),
      tag: curated ? `TENDENCIA #${i + 1}` : "NUEVO", tagEn: curated ? `TRENDING #${i + 1}` : "NEW",
    };
  });
}

const twin = (es, en, k = "text") => ({ [k]: es, [k + "En"]: en });
const titleGo = (s) => ({ ref: s.ref, kind: s.kind, id: s.id, title: s.title });
const FILL = { top: 0, left: 0, right: 0, bottom: 0 };

/** One slide: the backdrop, a scrim that fades into the page, then the tag, title, line and buttons at the bottom. */
function slide(s, c) {
  const pad = (side) => 20 + c.insets[side];
  return { type: "Stack", key: "slide-" + s.id, h: HERO_H, onTap: { go: { title: titleGo(s) } }, children: [
    { type: "Image", key: "slideImage-" + s.id, url: s.backdrop, fit: "cover", alt: s.title, altEn: s.title, positioned: FILL },
    ...[[240, 0.3], [160, 0.3], [88, 0.4]].map(([h, o], i) => ({ type: "Stack", key: `scrim${i}-${s.id}`, background: "surface", opacity: o, positioned: { left: 0, right: 0, bottom: 0, height: h } })),
    { type: "Column", key: "slideText-" + s.id, gap: 12, positioned: { left: pad("left"), right: pad("right"), bottom: 16 }, children: [
      { type: "Row", key: "slideChips-" + s.id, gap: 8, crossAxisAlignment: "center", children: [
        { type: "Row", key: "slideTagBox-" + s.id, padding: { x: 8, y: 4 }, radius: "small", background: "primary", children: [
          { type: "Text", key: "slideTag-" + s.id, style: "label", bold: true, ...twin(s.tag, s.tagEn) }] },
        { type: "Text", key: "slideSub-" + s.id, style: "caption", color: "muted", maxLines: 1, text: s.sub, textEn: s.subEn },
      ] },
      { type: "Text", key: "slideTitle-" + s.id, style: "h1", bold: true, maxLines: 2, text: s.title, textEn: s.title },
      { type: "Row", key: "slideButtons-" + s.id, gap: 8, crossAxisAlignment: "center", children: [
        { type: "ElevatedButton", key: "watch-" + s.id, flex: 1, icon: "play", ...twin("Ver ahora", "Watch now", "labelText"), onPressed: { go: { play: titleGo(s) } } },
        { type: "TextButton", key: "info-" + s.id, ...twin("Más info", "More info", "labelText"), onPressed: { go: { title: titleGo(s) } } },
      ] },
    ] },
  ] };
}

/**
 * The hero node for [slides]: one slide alone, else a pager that turns by itself.
 * The pager's key carries the number of slides: Kino's pager keeps the count of its first drawing.
 */
export function heroView(ctx, slides) {
  const c = caps(ctx);
  const nodes = slides.map((s) => slide(s, c));
  return nodes.length === 1 ? nodes[0] : { type: "PageView", key: "hero" + nodes.length, autoPlayMs: 6000, h: HERO_H, children: nodes };
}

/** What stands in for the hero while the data is not in. */
export const heroSkeleton = () => ({ type: "Skeleton", key: "heroSkeleton", shape: "block", height: HERO_H });
